ALTER TABLE mock_bank_accounts
    ADD COLUMN verification_method ENUM('BANK','EMAIL') NOT NULL DEFAULT 'BANK' AFTER bank_identity_id;

UPDATE mock_bank_accounts
SET verification_method='EMAIL'
WHERE bank_identity_id IS NULL OR bank_name='Family Bank';

INSERT IGNORE INTO mock_bank_identities(login,password_hash,digital_otp_hash,bank_name,account_holder_name,account_number)
VALUES('customer.demo@familybank.local',
       '$2b$12$koHrqkWObVyhCTYw9EjmOOFukIbfuKFyS1PQh9ZhYEuNrNx4XWd6a',
       NULL,'Family Bank','FAMILY BANK DEMO','888800001234');
