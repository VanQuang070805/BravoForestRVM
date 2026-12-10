-- Development-only simulated bank ledger. No real bank API is called.
CREATE TABLE mock_bank_accounts (
    bank_account_id       BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
    user_id               BIGINT UNSIGNED NOT NULL UNIQUE,
    bank_name             VARCHAR(100) NOT NULL,
    recipient_cipher      TEXT NOT NULL,
    account_last4         CHAR(4) NOT NULL,
    balance_vnd           BIGINT UNSIGNED NOT NULL DEFAULT 0,
    updated_at            DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_mba_user FOREIGN KEY (user_id) REFERENCES users(user_id)
) ENGINE=InnoDB;

CREATE TABLE mock_bank_transfers (
    transfer_id           BIGINT UNSIGNED PRIMARY KEY AUTO_INCREMENT,
    bank_account_id       BIGINT UNSIGNED NOT NULL,
    cashout_id            BIGINT UNSIGNED NOT NULL UNIQUE,
    amount_vnd            BIGINT UNSIGNED NOT NULL,
    transfer_reference    VARCHAR(120) NOT NULL UNIQUE,
    created_at            DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_mbt_account FOREIGN KEY (bank_account_id) REFERENCES mock_bank_accounts(bank_account_id),
    CONSTRAINT fk_mbt_cashout FOREIGN KEY (cashout_id) REFERENCES cashout_requests(cashout_id),
    CONSTRAINT chk_mbt_amount CHECK (amount_vnd > 0),
    INDEX idx_mbt_account_time (bank_account_id,created_at)
) ENGINE=InnoDB;
