<?php

namespace App\Service\Mailer;

use App\Entity\SageOrderExport;

final readonly class OrderPreparationMailer
{
    public function __construct(private SimpleMailerService $mailer)
    {
    }

    public function send(SageOrderExport $export): void
    {
        $order = $export->getOrder();
        $subject = sprintf('[ULTRAPOP] Commande préparée %s — %s', $order->getOrderNumber(), $export->getSageDocument() ?? 'Sage');
        $text = [
            'Une commande a été préparée et transmise à Sage.',
            'Commande : ' . $order->getOrderNumber(),
            'BC Sage : ' . ($export->getSageDocument() ?? 'Numéro non retourné par Sage'),
            'Client Sage : 9BTOC',
            'Date : ' . $export->getSentAt()->setTimezone(new \DateTimeZone('Europe/Paris'))->format('d/m/Y H:i'),
            'Client : ' . $order->getCustomerName(),
            'E-mail : ' . $order->getCustomerEmail(),
            'Livraison : ' . $order->getShippingName(),
            $order->getShippingStreet(),
            $order->getShippingPostalCode() . ' ' . $order->getShippingCity(),
            $order->getShippingCountryCode(),
            'Téléphone : ' . $order->getShippingPhone(),
            '',
            'Produits et dates de péremption :',
        ];

        foreach ($order->getItems() as $item) {
            $text[] = sprintf('%s — %s | Quantité : %d | Péremption : %s', $item->getProductReference(), $item->getProductName(), $item->getPreparedQuantity(), $item->getExpiryDate()?->format('d/m/Y') ?? 'Non renseignée');
        }

        $this->mailer->sendTemplateMessage($subject, 'emails/order_preparation_adv.html.twig', ['order' => $order, 'export' => $export, 'subject' => $subject], implode("\n", $text), ['adv@lnstrade.fr']);
    }
}
