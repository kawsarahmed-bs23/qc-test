-- QC-1222: points the local Drivers API's push settings in HOST_MASTER app.DriversApiSettings at the local Expo stub for
-- the PUSH-* cases: Push:Enabled = true, Push:ExpoUrl = $(EXPO_URL), Push:CoalesceSeconds = 3, Push:ReceiptDelaySeconds = 5
-- and every Push:Events:* switch on. HOST_MASTER wins over Push__* environment variables, so run this before starting the
-- Drivers API. The values found are kept once in dbo.E2E_QC1222_PushBackup; master-qc1222-push.remove.sql puts them back.
-- Run against MASTER_SQL_DATABASE with sqlcmd and EXPO_URL set (for example http://localhost:7199/push/send).
SET NOCOUNT ON;
SET XACT_ABORT ON;

IF OBJECT_ID(N'dbo.E2E_QC1222_PushBackup', N'U') IS NULL
BEGIN
    CREATE TABLE dbo.E2E_QC1222_PushBackup (SettingKey nvarchar(200) NOT NULL PRIMARY KEY, Value nvarchar(max) NULL);
    INSERT dbo.E2E_QC1222_PushBackup (SettingKey, Value)
    SELECT SettingKey, Value FROM app.DriversApiSettings
    WHERE Active = 1 AND SettingKey IN (N'Push:Enabled', N'Push:ExpoUrl', N'Push:CoalesceSeconds', N'Push:ReceiptDelaySeconds',
                                        N'Push:Events:JobOffer', N'Push:Events:Message', N'Push:Events:Sync');
END

UPDATE s SET Value = v.Value, Updated = GETUTCDATE(), UpdatedBy = N'e2e-qc1222'
FROM app.DriversApiSettings s
JOIN (VALUES (N'Push:Enabled', N'true'), (N'Push:ExpoUrl', N'$(EXPO_URL)'), (N'Push:CoalesceSeconds', N'3'),
             (N'Push:ReceiptDelaySeconds', N'5'), (N'Push:Events:JobOffer', N'true'), (N'Push:Events:Message', N'true'),
             (N'Push:Events:Sync', N'true')) v (SettingKey, Value) ON v.SettingKey = s.SettingKey
WHERE s.Active = 1;
PRINT CONCAT('Set ', @@ROWCOUNT, ' push setting(s) for the e2e run');
