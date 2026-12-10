-- Apply after 20261209_add_mock_banking.sql.
CREATE TABLE mock_bank_identities (
    bank_identity_id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
    login VARCHAR(150) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    bank_name VARCHAR(100) NOT NULL,
    account_holder_name VARCHAR(120) NOT NULL,
    account_number VARCHAR(34) NOT NULL UNIQUE,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE mock_bank_authorizations (
    authorization_id BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
    bank_identity_id BIGINT UNSIGNED NOT NULL,
    code_hash CHAR(64) NOT NULL,
    expires_at DATETIME NOT NULL,
    used_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_mbauth_identity FOREIGN KEY (bank_identity_id) REFERENCES mock_bank_identities(bank_identity_id),
    INDEX idx_mbauth_identity_time (bank_identity_id,created_at)
) ENGINE=InnoDB;

ALTER TABLE mock_bank_accounts
    ADD COLUMN bank_identity_id BIGINT UNSIGNED NULL AFTER user_id,
    ADD UNIQUE KEY uq_mba_identity (bank_identity_id),
    ADD CONSTRAINT fk_mba_identity FOREIGN KEY (bank_identity_id) REFERENCES mock_bank_identities(bank_identity_id);
