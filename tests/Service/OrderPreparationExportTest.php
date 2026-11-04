<?php

namespace App\Tests\Service;

use App\Entity\Order;
use App\Entity\OrderItem;
use App\Entity\SageOrderExport;
use App\Enum\OrderStatus;
use App\Exception\SageApiException;
use App\Repository\OrderRepository;
use App\Repository\SageOrderExportRepository;
use App\Service\AdminSageOrderManager;
use App\Service\Mailer\OrderPreparationMailer;
use App\Service\Mailer\SimpleMailerService;
use App\Service\OrderPreparationManager;
use App\Service\SageApiClient;
use Doctrine\ORM\EntityManagerInterface;
use Psr\Log\NullLogger;
use Symfony\Bundle\FrameworkBundle\Test\KernelTestCase;
use Symfony\Component\HttpClient\MockHttpClient;
use Symfony\Component\HttpClient\Response\MockResponse;
use Symfony\Component\Lock\LockFactory;
use Symfony\Component\Lock\Store\InMemoryStore;
use Symfony\Component\Mailer\MailerInterface;
use Symfony\Component\Mime\Email;
use Twig\Environment;
use Twig\Loader\FilesystemLoader;

final class OrderPreparationExportTest extends KernelTestCase
{
    private EntityManagerInterface $entityManager;
    private LockFactory $locks;
    private array $sageRequests = [];
    private array $emails = [];

    protected function setUp(): void
    {
        self::bootKernel();
        $this->entityManager = static::getContainer()->get(EntityManagerInterface::class);
        try {
            $this->entityManager->getConnection()->executeQuery('SELECT 1');
        } catch (\Throwable $exception) {
            self::markTestSkipped('Test database unavailable: ' . $exception->getMessage());
        }
        $this->entityManager->getConnection()->beginTransaction();
        $this->locks = new LockFactory(new InMemoryStore());
    }

    protected function tearDown(): void
    {
        if (isset($this->entityManager) && $this->entityManager->getConnection()->isTransactionActive()) {
            $this->entityManager->getConnection()->rollBack();
        }
        parent::tearDown();
    }

    public function testSuccessfulPreparationSendsOneSageOrderAndOneAdvRecap(): void
    {
        $order = $this->order();
        $manager = $this->manager();

        self::assertTrue($manager->completeAndExport($order));
        self::assertTrue($manager->completeAndExport($order));
        self::assertSame(OrderStatus::PREPARED, $order->getStatus());
        self::assertCount(1, $this->sageRequests);
        self::assertArrayNotHasKey('expiryDate', $this->sageRequests[0]['orderLines'][0]);
        self::assertArrayNotHasKey('expiry_date', $this->sageRequests[0]['orderLines'][0]);
        self::assertSame('9BTOC', $this->sageRequests[0]['numClient']);
        self::assertCount(1, $this->emails);
        $email = $this->emails[0];
        self::assertSame(['adv@lnstrade.fr'], array_map(static fn ($address): string => $address->getAddress(), $email->getTo()));
        foreach ([$order->getOrderNumber(), 'BC004200', '9BTOC', 'Marie Martin', 'marie@example.test', '12 rue du Test', '75001 Paris', '123456', 'Produit préparé', '15/03/2027'] as $value) {
            self::assertStringContainsString($value, $email->getTextBody());
            self::assertStringContainsString($value, $email->getHtmlBody());
        }
        self::assertStringContainsString('Quantité : 2', $email->getTextBody());
        self::assertTrue($manager->view($order)['notification_sent']);
    }

    public function testEmailFailureCanBeRetriedWithoutRecreatingTheSageOrder(): void
    {
        $order = $this->order();
        $manager = $this->manager(failFirstEmail: true);

        self::assertFalse($manager->completeAndExport($order));
        self::assertSame(OrderStatus::PREPARED, $order->getStatus());
        self::assertTrue($manager->view($order)['exported']);
        self::assertFalse($manager->view($order)['notification_sent']);
        self::assertTrue($manager->completeAndExport($order));
        self::assertTrue($manager->completeAndExport($order));
        self::assertCount(1, $this->sageRequests);
        self::assertCount(2, $this->emails);
        self::assertTrue($manager->view($order)['notification_sent']);
    }

    public function testMissingExpiryDatePreventsAnyExportOrEmail(): void
    {
        $order = $this->order();
        $order->getItems()->first()->setExpiryDate(null);

        try {
            $this->manager()->completeAndExport($order);
            self::fail('Missing expiry dates must prevent export.');
        } catch (\InvalidArgumentException $exception) {
            self::assertSame('admin.order.preparation.error.missing_expiry_date', $exception->getMessage());
        }
        self::assertSame([], $this->sageRequests);
        self::assertSame([], $this->emails);
    }

    public function testIncompleteQuantitiesPreventAnyExportOrEmail(): void
    {
        $order = $this->order();
        $order->getItems()->first()->setPreparedQuantity(1);
        $this->expectExceptionMessage('admin.order.preparation.error.incomplete');
        $this->manager()->completeAndExport($order);
    }

    public function testSageFailureKeepsPreparationEditableAndDoesNotSendEmail(): void
    {
        $order = $this->order();

        try {
            $this->manager(failSage: true)->completeAndExport($order);
            self::fail('A rejected Sage order must not produce an email.');
        } catch (SageApiException) {
            self::assertSame(OrderStatus::PREPARATION, $order->getStatus());
        }
        self::assertSame([], $this->emails);
        self::assertNull($this->entityManager->getRepository(SageOrderExport::class)->findOneBy(['customerOrder' => $order]));
    }

    public function testConcurrentCompletionIsRejected(): void
    {
        $order = $this->order();
        $lock = $this->locks->createLock('order-preparation-' . $order->getId(), 180);
        $lock->acquire();
        try {
            $this->expectExceptionMessage('admin.order.preparation.error.busy');
            $this->manager()->completeAndExport($order);
        } finally {
            $lock->release();
        }
    }

    private function order(): Order
    {
        $order = (new Order())->setOrderNumber('UP-20261102-' . random_int(10000, 99999))
            ->setCustomerName('Marie Martin')->setCustomerEmail('marie@example.test')
            ->setShippingName('Marie Martin')->setShippingStreet('12 rue du Test')
            ->setShippingPostalCode('75001')->setShippingCity('Paris')->setShippingCountryCode('FR')
            ->setShippingPhone('0102030405')->markPaid();
        $order->addItem((new OrderItem())->setProductName('Produit préparé')->setProductReference('123456')
            ->setProductEan('3760000000000')->setQuantity(2)->setPreparedQuantity(2)
            ->setExpiryDate(new \DateTimeImmutable('2027-03-15'))->setUnitPriceTaxExcludedCents(100)->setUnitPriceTaxIncludedCents(120));
        $order->refreshTotals();
        $this->entityManager->persist($order);
        $this->entityManager->flush();
        return $order;
    }

    private function manager(bool $failFirstEmail = false, bool $failSage = false): OrderPreparationManager
    {
        $http = new MockHttpClient(function (string $method, string $url, array $options) use ($failSage): MockResponse {
            if (str_ends_with($url, '/Auth/login')) return new MockResponse('{"accessToken":"test-token"}');
            $this->sageRequests[] = json_decode($options['body'], true, 512, JSON_THROW_ON_ERROR);
            return new MockResponse('{"message":"Bon de commande N° BC004200 créé avec succès."}', ['http_code' => $failSage ? 400 : 200, 'response_headers' => ['content-type: application/json']]);
        });
        $sage = new SageApiClient($http, 'https://sage.example.test', 'user', 'pass', new NullLogger());
        $sageOrders = new AdminSageOrderManager(static::getContainer()->get(OrderRepository::class), static::getContainer()->get(SageOrderExportRepository::class), $sage, $this->entityManager);
        $transport = $this->createStub(MailerInterface::class);
        $transport->method('send')->willReturnCallback(function (Email $email) use ($failFirstEmail): void {
            $this->emails[] = $email;
            if ($failFirstEmail && count($this->emails) === 1) throw new \RuntimeException('SMTP temporarily unavailable');
        });
        $twig = new Environment(new FilesystemLoader(dirname(__DIR__, 2) . '/templates'), ['autoescape' => 'html']);
        $mailer = new OrderPreparationMailer(new SimpleMailerService($transport, $twig, 'pro@ultrapop.com'));
        return new OrderPreparationManager($this->entityManager, $sageOrders, $mailer, new NullLogger(), $this->locks);
    }
}
