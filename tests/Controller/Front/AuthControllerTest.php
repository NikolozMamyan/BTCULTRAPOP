<?php

namespace App\Tests\Controller\Front;

use App\Entity\Address;
use App\Entity\Category;
use App\Entity\License;
use App\Entity\Product;
use App\Entity\User;
use App\Service\CartManager;
use Doctrine\DBAL\Connection;
use Doctrine\ORM\EntityManagerInterface;
use Symfony\Bundle\FrameworkBundle\Test\WebTestCase;
use Symfony\Component\Cache\Adapter\ArrayAdapter;
use Symfony\Component\Cache\Adapter\TraceableAdapter;
use Symfony\Component\Mime\Email;
use Symfony\Component\PasswordHasher\Hasher\UserPasswordHasherInterface;

final class AuthControllerTest extends WebTestCase
{
    public function testGuestProfileDisplaysSplitAuthenticationForms(): void
    {
        $client = static::createClient();
        $client->request('GET', '/profil');

        self::assertResponseIsSuccessful();
        self::assertSelectorExists('.split-auth-card');
        self::assertSelectorExists('.split-auth-image img[src*="/assets/img/auth/login_form"]');
        self::assertSelectorExists('form[action="/auth/login"][method="post"] input[name="_csrf_token"]');
        self::assertSelectorExists('form[action="/auth/register"][method="post"] input[name="_csrf_token"]');
        self::assertSelectorExists('form[action="/auth/register"] input[name="first_name"]');
        self::assertSelectorExists('form[action="/auth/register"] input[name="address_name"]');
        self::assertSelectorExists('form[action="/auth/register"] input[name="accept_terms"][required]');
        self::assertSelectorExists('.profile-auth__forgot[href="/auth/mot-de-passe-oublie"]');
        self::assertSelectorExists('.profile-auth__terms a[href="/conditions-generales-de-vente"]');
        self::assertSelectorExists('.profile-auth__terms a[href="/politique-de-confidentialite"]');
        self::assertSelectorExists('[data-action="profile-auth#showRegister"]');
        self::assertSelectorExists('[data-action="profile-auth#showLogin"]');
    }

    public function testProfileKeepsOnlyASafeStorefrontReturnUrl(): void
    {
        $client = static::createClient();
        $this->skipIfDatabaseIsUnavailable();
        $crawler = $client->request('GET', '/profil?return_to=%2Flicences%3Flicense%3DNaruto');

        self::assertResponseIsSuccessful();
        self::assertSame(
            '/licences?license=Naruto',
            $crawler->filter('form[action="/auth/login"] input[name="return_to"]')->attr('value'),
        );
        self::assertSame(
            '/licences?license=Naruto',
            $crawler->filter('form[action="/auth/register"] input[name="return_to"]')->attr('value'),
        );

        $client->request('GET', '/profil?return_to=https%3A%2F%2Fexample.com%2Fphishing');

        self::assertResponseIsSuccessful();
        self::assertSelectorNotExists('input[name="return_to"]');
    }

    public function testRegularUserIsRedirectedToShopAfterLogin(): void
    {
        $client = static::createClient();
        $this->skipIfDatabaseIsUnavailable();

        $email = sprintf('customer-%s@example.com', bin2hex(random_bytes(4)));
        $password = 'customer-password';
        $entityManager = static::getContainer()->get(EntityManagerInterface::class);
        $passwordHasher = static::getContainer()->get(UserPasswordHasherInterface::class);
        \assert($entityManager instanceof EntityManagerInterface);
        \assert($passwordHasher instanceof UserPasswordHasherInterface);

        $user = (new User())
            ->setEmail($email)
            ->setFirstName('Client')
            ->setLastName('ULTRAPOP');
        $user->setPassword($passwordHasher->hashPassword($user, $password));

        try {
            $entityManager->persist($user);
            $entityManager->flush();

            $crawler = $client->request('GET', '/profil');
            $loginToken = $crawler->filter('form[action="/auth/login"][method="post"] input[name="_csrf_token"]')->attr('value');

            $client->request('POST', '/auth/login', [
                '_csrf_token' => $loginToken,
                'email' => $email,
                'password' => $password,
            ]);

            self::assertResponseRedirects('/boutique');
        } finally {
            $connection = static::getContainer()->get(Connection::class);
            \assert($connection instanceof Connection);
            $connection->delete('app_user', ['email' => $email]);
        }
    }

    public function testRegistrationRequiresExplicitTermsAcceptance(): void
    {
        $client = static::createClient();
        $crawler = $client->request('GET', '/profil');
        $token = $crawler->filter('form[action="/auth/register"] input[name="_csrf_token"]')->attr('value');

        $client->request('POST', '/auth/register', [
            '_csrf_token' => $token,
            'last_name' => 'Sans',
            'first_name' => 'Accord',
            'email' => 'sans-accord@example.com',
            'password' => 'password-secure',
            'street' => '10 rue Test',
            'postal_code' => '75001',
            'city' => 'Paris',
        ]);

        self::assertResponseRedirects('/profil');
        $client->followRedirect();
        self::assertSelectorTextContains('.profile-flash--error', 'conditions générales de vente');
    }

    public function testRepeatedRegistrationAttemptsFromTheSameIpAreLimited(): void
    {
        $client = static::createClient([], ['REMOTE_ADDR' => '192.0.2.63']);
        $client->disableReboot();
        static::getContainer()->set('cache.rate_limiter', new TraceableAdapter(new class extends ArrayAdapter {
            public function reset(): void
            {
                // Keep the counters between requests, as the production cache does.
            }
        }));
        $crawler = $client->request('GET', '/profil');
        self::assertResponseIsSuccessful();
        $token = $crawler->filter('form[action="/auth/register"] input[name="_csrf_token"]')->attr('value');

        for ($attempt = 0; $attempt < 6; ++$attempt) {
            $client->request('POST', '/auth/register', ['_csrf_token' => $token]);
            self::assertResponseRedirects('/profil');
        }

        $client->request('POST', '/auth/register', ['_csrf_token' => $token]);

        self::assertResponseStatusCodeSame(429);
        self::assertResponseHasHeader('Retry-After');
        self::assertEmailCount(0);
    }

    public function testRegistrationCreatesTheAccountOnlyAfterEmailConfirmation(): void
    {
        $client = static::createClient();
        $this->skipIfDatabaseIsUnavailable();

        $email = sprintf('welcome-%s@example.com', bin2hex(random_bytes(4)));
        $crawler = $client->request('GET', '/profil');
        $token = $crawler->filter('form[action="/auth/register"] input[name="_csrf_token"]')->attr('value');
        $connection = static::getContainer()->get(Connection::class);
        \assert($connection instanceof Connection);

        try {
            $client->request('POST', '/auth/register', [
                '_csrf_token' => $token,
                'last_name' => 'Welcome',
                'first_name' => 'Nina',
                'email' => $email,
                'password' => 'password-secure',
                'address_name' => 'Maison',
                'street' => '10 rue Test',
                'postal_code' => '75001',
                'city' => 'Paris',
                'accept_terms' => '1',
            ]);

            self::assertResponseRedirects('/auth/confirmer-inscription', 303);
            self::assertFalse($connection->fetchOne('SELECT id FROM app_user WHERE email = ?', [$email]));
            self::assertEmailCount(1);
            $verificationEmail = self::getMailerMessage();
            self::assertInstanceOf(Email::class, $verificationEmail);
            self::assertEmailHeaderSame($verificationEmail, 'To', $email);
            self::assertSame(1, preg_match('/\b([0-9]{6})\b/', (string) $verificationEmail->getTextBody(), $matches));
            $code = $matches[1];

            $confirmation = $client->followRedirect();
            $confirmationToken = $confirmation->filter('form[action="/auth/confirmer-inscription"] input[name="_csrf_token"]')->attr('value');
            $client->request('POST', '/auth/confirmer-inscription', [
                '_csrf_token' => $confirmationToken,
                'code' => '000000' === $code ? '111111' : '000000',
            ]);

            self::assertResponseRedirects('/auth/confirmer-inscription', 303);
            self::assertFalse($connection->fetchOne('SELECT id FROM app_user WHERE email = ?', [$email]));
            self::assertEmailCount(0);
            $client->followRedirect();
            self::assertSelectorTextContains('.profile-flash--error', 'Le code est incorrect');

            $client->request('POST', '/auth/confirmer-inscription', [
                '_csrf_token' => $confirmationToken,
                'code' => $code,
            ]);

            self::assertResponseRedirects('/profil');
            self::assertSame(1, (int) $connection->fetchOne('SELECT verified FROM app_user WHERE email = ?', [$email]));
            self::assertEmailCount(1);

            $message = self::getMailerMessage();
            self::assertNotNull($message);
            self::assertEmailHeaderSame($message, 'To', $email);
            self::assertEmailHeaderSame($message, 'Subject', 'Bienvenue dans la communauté ULTRAPOP');
            self::assertEmailHtmlBodyContains($message, 'Bienvenue Nina');

            $client->request('POST', '/auth/confirmer-inscription', ['_csrf_token' => $confirmationToken, 'code' => $code]);
            self::assertResponseRedirects('/profil#inscription', 303);
            self::assertEmailCount(0);
        } finally {
            $connection->delete('app_user', ['email' => $email]);
        }
    }

    public function testPasswordResetRequestSendsTokenAndUpdatesPassword(): void
    {
        $client = static::createClient();
        $this->skipIfPasswordResetTableIsUnavailable();

        $email = sprintf('reset-%s@example.com', bin2hex(random_bytes(4)));
        $oldPassword = 'old-password-secure';
        $newPassword = 'new-password-secure';
        $entityManager = static::getContainer()->get(EntityManagerInterface::class);
        $passwordHasher = static::getContainer()->get(UserPasswordHasherInterface::class);
        \assert($entityManager instanceof EntityManagerInterface);
        \assert($passwordHasher instanceof UserPasswordHasherInterface);

        $user = (new User())
            ->setEmail($email)
            ->setFirstName('Reset')
            ->setLastName('Client');
        $user->setPassword($passwordHasher->hashPassword($user, $oldPassword));

        try {
            $entityManager->persist($user);
            $entityManager->flush();

            $crawler = $client->request('GET', '/auth/mot-de-passe-oublie');
            self::assertResponseIsSuccessful();
            $requestToken = $crawler->filter('form[action="/auth/mot-de-passe-oublie"] input[name="_csrf_token"]')->attr('value');

            $client->request('POST', '/auth/mot-de-passe-oublie', [
                '_csrf_token' => $requestToken,
                'email' => $email,
            ]);

            self::assertResponseRedirects('/auth/mot-de-passe-oublie');
            self::assertEmailCount(1);

            $message = self::getMailerMessage();
            self::assertNotNull($message);
            self::assertEmailHeaderSame($message, 'To', $email);
            self::assertEmailHeaderSame($message, 'Subject', 'Réinitialisation de ton mot de passe ULTRAPOP');

            $htmlBody = html_entity_decode($message->getHtmlBody() ?? '', ENT_QUOTES | ENT_HTML5);
            self::assertMatchesRegularExpression('#/auth/reinitialiser-mot-de-passe/([a-f0-9]{32}\.[a-f0-9]{64})#', $htmlBody);
            preg_match('#/auth/reinitialiser-mot-de-passe/([a-f0-9]{32}\.[a-f0-9]{64})#', $htmlBody, $matches);
            $resetToken = $matches[1];

            $crawler = $client->request('GET', sprintf('/auth/reinitialiser-mot-de-passe/%s', $resetToken));
            self::assertResponseIsSuccessful();
            $updateToken = $crawler->filter('form[action="/auth/reinitialiser-mot-de-passe/'.$resetToken.'"] input[name="_csrf_token"]')->attr('value');

            $client->request('POST', sprintf('/auth/reinitialiser-mot-de-passe/%s', $resetToken), [
                '_csrf_token' => $updateToken,
                'password' => $newPassword,
                'password_confirmation' => $newPassword,
            ]);

            self::assertResponseRedirects('/profil');

            $entityManager->clear();
            $updatedUser = static::getContainer()->get(\App\Repository\UserRepository::class)->loadUserByIdentifier($email);
            self::assertInstanceOf(User::class, $updatedUser);
            self::assertFalse($passwordHasher->isPasswordValid($updatedUser, $oldPassword));
            self::assertTrue($passwordHasher->isPasswordValid($updatedUser, $newPassword));
        } finally {
            $connection = static::getContainer()->get(Connection::class);
            \assert($connection instanceof Connection);
            $connection->delete('app_user', ['email' => $email]);
        }
    }

    public function testSavedAddressIsCollapsedIntoCardOnCartPage(): void
    {
        $client = static::createClient();
        $this->skipIfDatabaseIsUnavailable();

        $suffix = bin2hex(random_bytes(4));
        $email = sprintf('cart-address-%s@example.com', $suffix);
        $password = 'customer-password';
        $reference = sprintf('CART-ADDRESS-%s', strtoupper($suffix));
        $categoryName = sprintf('Cart Address Category %s', $suffix);
        $licenseName = sprintf('Cart Address License %s', $suffix);
        $entityManager = static::getContainer()->get(EntityManagerInterface::class);
        $passwordHasher = static::getContainer()->get(UserPasswordHasherInterface::class);
        $cartManager = static::getContainer()->get(CartManager::class);
        \assert($entityManager instanceof EntityManagerInterface);
        \assert($passwordHasher instanceof UserPasswordHasherInterface);
        \assert($cartManager instanceof CartManager);

        $user = (new User())
            ->setEmail($email)
            ->setFirstName('Client')
            ->setLastName('Adresse');
        $user->setPassword($passwordHasher->hashPassword($user, $password));
        $user->addAddress(
            (new Address())
                ->setName('Maison')
                ->setStreet('12 rue de la Livraison')
                ->setPostalCode('75010')
                ->setCity('Paris')
                ->setCountryCode('FR')
                ->setPhone('0601020304')
                ->setDefaultAddress(true),
        );

        $category = (new Category())->setName($categoryName);
        $license = (new License())->setName($licenseName);
        $product = (new Product())
            ->setName('Cart Address Product')
            ->setReference($reference)
            ->setCategory($category)
            ->setLicense($license)
            ->setPriceTaxExcluded('10.000000')
            ->setPriceTaxIncluded('12.000000')
            ->setQuantity(5);
        $cart = $cartManager->createCart($user, sprintf('cart-address-%s', $suffix));
        $cartManager->addProduct($cart, $product);

        try {
            $entityManager->persist($user);
            $entityManager->persist($category);
            $entityManager->persist($license);
            $entityManager->persist($product);
            $entityManager->persist($cart);
            $entityManager->flush();

            $crawler = $client->request('GET', '/profil');
            $loginToken = $crawler->filter('form[action="/auth/login"][method="post"] input[name="_csrf_token"]')->attr('value');

            $client->request('POST', '/auth/login', [
                '_csrf_token' => $loginToken,
                'email' => $email,
                'password' => $password,
            ]);

            self::assertResponseRedirects('/boutique');

            $client->request('GET', '/cart');
            self::assertResponseIsSuccessful();
            self::assertSelectorExists('form.checkout-address-form[data-controller="checkout-address"]');
            self::assertSelectorTextContains('.checkout-address-card', 'Client Adresse');
            self::assertSelectorTextContains('.checkout-address-card', $email);
            self::assertSelectorTextContains('.checkout-address-card', '12 rue de la Livraison');
            self::assertSelectorExists(sprintf('input[name="checkout_address[email]"][value="%s"]', $email));
            self::assertSelectorExists('.checkout-address-card__edit[data-action="checkout-address#edit"]');
            self::assertSelectorExists('#checkout-address-editor[hidden]');
            self::assertSelectorNotExists('input[name="checkout_address[acceptTerms]"]');
        } finally {
            $connection = static::getContainer()->get(Connection::class);
            \assert($connection instanceof Connection);
            $connection->delete('cart', ['token' => sprintf('cart-address-%s', $suffix)]);
            $connection->delete('product', ['reference' => $reference]);
            $connection->delete('category', ['name' => $categoryName]);
            $connection->delete('product_license', ['name' => $licenseName]);
            $connection->delete('app_user', ['email' => $email]);
        }
    }

    private function skipIfDatabaseIsUnavailable(): void
    {
        try {
            $connection = static::getContainer()->get(Connection::class);
            \assert($connection instanceof Connection);
            $connection->executeQuery('SELECT 1');
        } catch (\Throwable $exception) {
            self::markTestSkipped(sprintf('Database connection is unavailable in test env: %s', $exception->getMessage()));
        }
    }

    private function skipIfPasswordResetTableIsUnavailable(): void
    {
        $this->skipIfDatabaseIsUnavailable();

        try {
            $connection = static::getContainer()->get(Connection::class);
            \assert($connection instanceof Connection);
            $connection->executeQuery('SELECT COUNT(*) FROM password_reset_token');
        } catch (\Throwable $exception) {
            self::markTestSkipped(sprintf('Password reset table is unavailable in test env: %s', $exception->getMessage()));
        }
    }
}
