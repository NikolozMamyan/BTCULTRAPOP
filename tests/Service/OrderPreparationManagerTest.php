<?php

namespace App\Tests\Service;

use App\Entity\Order;
use App\Entity\OrderItem;
use App\Entity\Product;
use App\Service\AdminSageOrderManager;
use App\Service\OrderPreparationManager;
use Doctrine\ORM\EntityManagerInterface;
use PHPUnit\Framework\TestCase;
use App\Service\Mailer\OrderPreparationMailer;
use App\Service\Mailer\SimpleMailerService;
use Psr\Log\NullLogger;
use Symfony\Component\Lock\LockFactory;
use Symfony\Component\Lock\Store\InMemoryStore;
use Symfony\Component\Mailer\MailerInterface;
use Twig\Environment;
use Twig\Loader\FilesystemLoader;

final class OrderPreparationManagerTest extends TestCase
{
    public function testItTracksScannedAndManuallyAdjustedQuantities(): void
    {
        $order = (new Order())
            ->setOrderNumber('UP-20261001-1')
            ->markPaid();
        $item = (new OrderItem())
            ->setProductName('Figurine test')
            ->setProductEan('3760000000000')
            ->setExpiryDate(new \DateTimeImmutable('2027-03-15'))
            ->setQuantity(2);
        $order->addItem($item);

        $entityManager = $this->createMock(EntityManagerInterface::class);
        $entityManager->expects(self::exactly(3))->method('flush');
        $manager = $this->manager($entityManager);

        $firstScan = $manager->scan($order, '3760000000000');
        self::assertSame(1, $firstScan['item']['prepared_quantity']);
        self::assertFalse($firstScan['preparation']['complete']);

        $secondScan = $manager->scan($order, '3760000000000');
        self::assertSame(2, $secondScan['item']['prepared_quantity']);
        self::assertTrue($secondScan['preparation']['complete']);
        self::assertSame(100, $secondScan['preparation']['progress']);

        $adjusted = $manager->updateQuantity($order, $item, 1);
        self::assertSame(1, $adjusted['item']['prepared_quantity']);
        self::assertSame(1, $adjusted['preparation']['remaining_quantity']);
        self::assertFalse($adjusted['preparation']['complete']);
    }

    public function testItRejectsAProductOutsideTheOrder(): void
    {
        $order = (new Order())
            ->setOrderNumber('UP-20261001-2')
            ->markPaid()
            ->addItem((new OrderItem())
                ->setProductName('Figurine test')
                ->setProductEan('3760000000000'));
        $entityManager = $this->createStub(EntityManagerInterface::class);
        $manager = $this->manager($entityManager);

        $this->expectException(\InvalidArgumentException::class);
        $this->expectExceptionMessage('admin.order.preparation.error.product_not_expected');

        $manager->scan($order, '3769999999999');
    }

    public function testItUsesTheCurrentProductEanWhenTheOrderSnapshotIsEmpty(): void
    {
        $product = (new Product())
            ->setName('Bonbons Naruto')
            ->setReference('51269')
            ->setEan('3770030630269');
        $item = (new OrderItem())
            ->setProduct($product)
            ->setProductName('Bonbons Naruto')
            ->setProductReference('51269')
            ->setExpiryDate(new \DateTimeImmutable('2027-03-15'))
            ->setProductEan(null);
        $order = (new Order())
            ->setOrderNumber('UP-20261001-3')
            ->markPaid()
            ->addItem($item);
        $entityManager = $this->createMock(EntityManagerInterface::class);
        $entityManager->expects(self::once())->method('flush');
        $manager = $this->manager($entityManager);

        $view = $manager->view($order);
        self::assertSame('3770030630269', $view['items'][0]['ean']);

        $result = $manager->scan($order, '3770030630269');
        self::assertSame(1, $result['item']['prepared_quantity']);
        self::assertTrue($result['preparation']['complete']);
    }

    public function testExpiryDatesAreSavedAndRequiredEvenWhenQuantitiesAreComplete(): void
    {
        $item = (new OrderItem())->setProductName('Produit test')->setPreparedQuantity(1);
        $order = (new Order())->markPaid()->addItem($item);
        $entityManager = $this->createMock(EntityManagerInterface::class);
        $entityManager->expects(self::exactly(2))->method('flush');
        $manager = $this->manager($entityManager);
        self::assertSame(100, $manager->view($order)['progress']);
        self::assertSame(1, $manager->view($order)['missing_expiry_dates']);
        self::assertFalse($manager->view($order)['complete']);

        $saved = $manager->updateExpiryDate($order, $item, '2027-03-15');
        self::assertSame('2027-03-15', $item->getExpiryDate()?->format('Y-m-d'));
        self::assertSame('2027-03-15', $saved['item']['expiry_date']);
        self::assertTrue($saved['preparation']['complete']);
        self::assertSame(0, $saved['preparation']['missing_expiry_dates']);

        $cleared = $manager->updateExpiryDate($order, $item, '');
        self::assertNull($item->getExpiryDate());
        self::assertFalse($cleared['preparation']['complete']);
    }

    public function testInvalidExpiryDateDoesNotChangeTheSavedDate(): void
    {
        $item = (new OrderItem())->setProductName('Produit test')->setExpiryDate(new \DateTimeImmutable('2027-03-15'));
        $order = (new Order())->markPaid()->addItem($item);
        $entityManager = $this->createMock(EntityManagerInterface::class);
        $entityManager->expects(self::never())->method('flush');
        $manager = $this->manager($entityManager);

        foreach (['2027-02-30', '2027-3-1', '2027-03-15T00:00:00', "2027-03-15\0"] as $value) {
            try {
                $manager->updateExpiryDate($order, $item, $value);
                self::fail('An invalid date must be rejected.');
            } catch (\InvalidArgumentException $exception) {
                self::assertSame('admin.order.preparation.error.invalid_expiry_date', $exception->getMessage());
            }
            self::assertSame('2027-03-15', $item->getExpiryDate()?->format('Y-m-d'));
        }
    }

    public function testExpiryDateCannotBeChangedForAnotherOrdersItem(): void
    {
        $order = (new Order())->markPaid();
        $item = (new OrderItem())->setOrder(new Order());
        $this->expectExceptionMessage('admin.order.preparation.error.item_not_found');
        $this->manager($this->createStub(EntityManagerInterface::class))->updateExpiryDate($order, $item, '2027-03-15');
    }

    private function manager(EntityManagerInterface $entityManager): OrderPreparationManager
    {
        $sageOrders = (new \ReflectionClass(AdminSageOrderManager::class))->newInstanceWithoutConstructor();
        $mailer = new OrderPreparationMailer(new SimpleMailerService($this->createStub(MailerInterface::class), new Environment(new FilesystemLoader(dirname(__DIR__, 2) . '/templates')), 'pro@ultrapop.com'));

        return new OrderPreparationManager($entityManager, $sageOrders, $mailer, new NullLogger(), new LockFactory(new InMemoryStore()));
    }
}
