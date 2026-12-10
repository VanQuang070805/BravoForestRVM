ALTER TABLE mock_bank_accounts
    DROP INDEX user_id,
    ADD COLUMN active BOOLEAN NOT NULL DEFAULT TRUE AFTER user_id,
    ADD INDEX idx_mba_user_active (user_id, active);

ALTER TABLE cashout_requests
    ADD COLUMN bank_account_id BIGINT UNSIGNED NULL AFTER user_id,
    ADD CONSTRAINT fk_co_bank_account FOREIGN KEY (bank_account_id) REFERENCES mock_bank_accounts(bank_account_id);

CREATE TABLE cashout_email_challenges (
    challenge_id CHAR(36) PRIMARY KEY,
    user_id BIGINT UNSIGNED NOT NULL,
    purpose ENUM('RECIPIENT','CASHOUT') NOT NULL,
    code_hash CHAR(64) NOT NULL,
    payload_cipher TEXT NOT NULL,
    attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    expires_at DATETIME NOT NULL,
    used_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_cec_user FOREIGN KEY (user_id) REFERENCES users(user_id),
    INDEX idx_cec_user_purpose_time (user_id,purpose,created_at)
) ENGINE=InnoDB;

CREATE TABLE admin_payout_source (
    source_account_id TINYINT UNSIGNED PRIMARY KEY,
    bank_identity_id BIGINT UNSIGNED NOT NULL,
    balance_vnd BIGINT UNSIGNED NOT NULL DEFAULT 0,
    linked_by BIGINT UNSIGNED NOT NULL,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_aps_identity FOREIGN KEY (bank_identity_id) REFERENCES mock_bank_identities(bank_identity_id),
    CONSTRAINT fk_aps_admin FOREIGN KEY (linked_by) REFERENCES users(user_id),
    CONSTRAINT chk_aps_singleton CHECK (source_account_id=1)
) ENGINE=InnoDB;

CREATE TABLE admin_payout_ledger (
    ledger_id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
    cashout_id BIGINT UNSIGNED NULL UNIQUE,
    amount_vnd BIGINT NOT NULL,
    balance_after_vnd BIGINT UNSIGNED NOT NULL,
    transfer_reference VARCHAR(120) NULL UNIQUE,
    created_by BIGINT UNSIGNED NOT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_apl_cashout FOREIGN KEY (cashout_id) REFERENCES cashout_requests(cashout_id),
    CONSTRAINT fk_apl_admin FOREIGN KEY (created_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

-- Dedicated Family Bank identity for the local admin payout simulation.
INSERT INTO mock_bank_identities(login,password_hash,digital_otp_hash,bank_name,account_holder_name,account_number)
VALUES('treasury.demo@familybank.local',
       '$2b$12$V3yMd3Zae.hTUsT9YZe7a.N9mZrM/iApapdBprJgWjVO3XtmyCVri',
       '$2b$12$ynI6voz22VueNxMkd6K97eqLFcCdI/LYDXvNziRJNQXA.b2PPv3Qq',
       'Family Bank','BRAVOFOREST TREASURY','888800009999');
