<?php

namespace App\Service;

use App\Entity\Address;
use App\Entity\User;
use App\Service\Mailer\SimpleMailerService;
use Doctrine\ORM\EntityManagerInterface;
use Symfony\Component\DependencyInjection\Attribute\Autowire;
use Symfony\Component\HttpFoundation\Session\SessionInterface;
use Symfony\Component\RateLimiter\RateLimit;
use Symfony\Component\RateLimiter\RateLimiterFactory;
use Symfony\Contracts\Translation\TranslatorInterface;

final readonly class RegistrationManager
{
    private const SESSION_KEY = 'pending_registration';
    private const CODE_TTL_MINUTES = 10;
    private const CODE_ATTEMPTS = 5;

    public function __construct(
        private EntityManagerInterface $entityManager,
        private SimpleMailerService $mailer,
        private TranslatorInterface $translator,
        private RateLimiterFactory $registrationIpLimiter,
        private RateLimiterFactory $registrationEmailLimiter,
        #[Autowire('%kernel.secret%')]
        private string $secret,
    ) {
    }

    public function consumeAttempt(?string $ip): RateLimit
    {
        return $this->registrationIpLimiter->create(hash_hmac('sha256', $ip ?? 'unknown', $this->secret))->consume();
    }

    public function sendCode(SessionInterface $session, User $user, Address $address, string $returnTo): RateLimit
    {
        $email = $user->getEmail();
        $limit = $this->registrationEmailLimiter->create(hash_hmac('sha256', $email, $this->secret))->consume();
        if (!$limit->isAccepted()) {
            return $limit;
        }

        $code = sprintf('%06d', random_int(0, 999999));
        $this->mailer->sendTextMessage(
            subject: $this->translator->trans('auth.register.confirm.email_subject'),
            message: $this->translator->trans('auth.register.confirm.email_body', [
                '%code%' => $code,
                '%minutes%' => self::CODE_TTL_MINUTES,
            ]),
            to: [$email],
        );

        $session->set(self::SESSION_KEY, [
            'email' => $email,
            'first_name' => $user->getFirstName(),
            'last_name' => $user->getLastName(),
            'password_hash' => $user->getPassword(),
            'locale' => $user->getPreferredLocale(),
            'address_name' => $address->getName(),
            'street' => $address->getStreet(),
            'postal_code' => $address->getPostalCode(),
            'city' => $address->getCity(),
            'country_code' => $address->getCountryCode(),
            'return_to' => $returnTo,
            'code_hash' => hash_hmac('sha256', $code, $this->secret),
            'expires' => time() + self::CODE_TTL_MINUTES * 60,
            'attempts_left' => self::CODE_ATTEMPTS,
        ]);

        return $limit;
    }

    public function pending(SessionInterface $session): ?array
    {
        $pending = $session->get(self::SESSION_KEY);
        if (null !== $pending && $pending['expires'] <= time()) {
            $session->remove(self::SESSION_KEY);

            return null;
        }

        return $pending;
    }

    public function confirm(SessionInterface $session, string $code): ?User
    {
        $pending = $this->pending($session);
        if (null === $pending) {
            return null;
        }

        if (!hash_equals($pending['code_hash'], hash_hmac('sha256', trim($code), $this->secret))) {
            if (0 === --$pending['attempts_left']) {
                $session->remove(self::SESSION_KEY);
            } else {
                $session->set(self::SESSION_KEY, $pending);
            }

            return null;
        }

        $session->remove(self::SESSION_KEY);
        $user = (new User())
            ->setEmail($pending['email'])
            ->setFirstName($pending['first_name'])
            ->setLastName($pending['last_name'])
            ->setPassword($pending['password_hash'])
            ->setPreferredLocale($pending['locale'])
            ->setVerified(true);
        $user->addAddress((new Address())
            ->setName($pending['address_name'])
            ->setStreet($pending['street'])
            ->setPostalCode($pending['postal_code'])
            ->setCity($pending['city'])
            ->setCountryCode($pending['country_code'])
            ->setDefaultAddress(true));

        $this->entityManager->persist($user);
        $this->entityManager->flush();

        return $user;
    }
}
