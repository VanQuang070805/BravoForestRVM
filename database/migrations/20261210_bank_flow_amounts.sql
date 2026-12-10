-- Apply after 20261210_bank_flow_purposes.sql.
ALTER TABLE mock_bank_authorizations
    ADD COLUMN points INT UNSIGNED NULL AFTER bank_account_id,
    ADD COLUMN policy_version INT UNSIGNED NULL AFTER points;
ALTER TABLE family_bank_otp_challenges
    ADD COLUMN points INT UNSIGNED NULL AFTER bank_account_id,
    ADD COLUMN policy_version INT UNSIGNED NULL AFTER points;
