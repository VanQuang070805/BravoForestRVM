ALTER TABLE mock_bank_identities
    ADD COLUMN digital_otp_hash VARCHAR(255) NULL AFTER password_hash;
