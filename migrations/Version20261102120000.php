<?php

declare(strict_types=1);

namespace DoctrineMigrations;

use Doctrine\DBAL\Schema\Schema;
use Doctrine\Migrations\AbstractMigration;

final class Version20261102120000 extends AbstractMigration
{
    public function getDescription(): string
    {
        return 'Ajoute les peremptions des produits prepares et le suivi du recapitulatif ADV.';
    }

    public function up(Schema $schema): void
    {
        $this->addSql('ALTER TABLE order_item ADD expiry_date DATE DEFAULT NULL');
        $this->addSql('ALTER TABLE sage_order_export ADD adv_notification_sent_at DATETIME DEFAULT NULL');
    }

    public function down(Schema $schema): void
    {
        $this->addSql('ALTER TABLE order_item DROP expiry_date');
        $this->addSql('ALTER TABLE sage_order_export DROP adv_notification_sent_at');
    }
}
