-- QC-1222: puts back the HOST_MASTER push settings master-qc1222-push.apply.sql changed, from dbo.E2E_QC1222_PushBackup,
-- and drops the backup. Nothing happens when there is no backup. Run against MASTER_SQL_DATABASE.
SET NOCOUNT ON;
SET XACT_ABORT ON;

IF OBJECT_ID(N'dbo.E2E_QC1222_PushBackup', N'U') IS NOT NULL
BEGIN
    UPDATE s SET Value = b.Value, Updated = GETUTCDATE(), UpdatedBy = N'e2e-qc1222'
    FROM app.DriversApiSettings s
    JOIN dbo.E2E_QC1222_PushBackup b ON b.SettingKey = s.SettingKey
    WHERE s.Active = 1;
    PRINT CONCAT('Restored ', @@ROWCOUNT, ' push setting(s)');
    DROP TABLE dbo.E2E_QC1222_PushBackup;
END
