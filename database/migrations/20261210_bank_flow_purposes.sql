-- Apply after 20261210_family_bank_otp.sql.
ALTER TABLE mock_bank_authorizations
    ADD COLUMN purpose ENUM('LINK','TRANSFER') NOT NULL DEFAULT 'LINK' AFTER code_hash,
    ADD COLUMN user_id BIGINT UNSIGNED NULL AFTER purpose,
    ADD COLUMN bank_account_id BIGINT UNSIGNED NULL AFTER user_id,
    ADD CONSTRAINT fk_mbauth_user FOREIGN KEY (user_id) REFERENCES users(user_id),
    ADD CONSTRAINT fk_mbauth_account FOREIGN KEY (bank_account_id) REFERENCES mock_bank_accounts(bank_account_id);

ALTER TABLE family_bank_otp_challenges
    ADD COLUMN purpose ENUM('LINK','TRANSFER') NOT NULL DEFAULT 'LINK' AFTER code_hash,
    ADD COLUMN user_id BIGINT UNSIGNED NULL AFTER purpose,
    ADD COLUMN bank_account_id BIGINT UNSIGNED NULL AFTER user_id,
    ADD CONSTRAINT fk_fbotp_user FOREIGN KEY (user_id) REFERENCES users(user_id),
    ADD CONSTRAINT fk_fbotp_account FOREIGN KEY (bank_account_id) REFERENCES mock_bank_accounts(bank_account_id);
