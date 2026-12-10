-- Apply after 20261210_verify_mock_bank_links.sql.
CREATE TABLE family_bank_otp_challenges (
    challenge_id CHAR(36) PRIMARY KEY,
    bank_identity_id BIGINT UNSIGNED NOT NULL,
    code_hash CHAR(64) NOT NULL,
    attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
    expires_at DATETIME NOT NULL,
    used_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_fbotp_identity FOREIGN KEY (bank_identity_id) REFERENCES mock_bank_identities(bank_identity_id),
    INDEX idx_fbotp_identity_time (bank_identity_id,created_at)
) ENGINE=InnoDB;
