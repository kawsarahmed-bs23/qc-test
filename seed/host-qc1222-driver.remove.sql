-- QC-1222: deletes the host user of the local driver e2e.qc1222.driver@quarryconnect.test with its role. Run the push spec's own
-- clean-up (host-qc918.remove.sql) first if it assigned this driver Jobs.
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @Email nvarchar(256) = N'e2e.qc1222.driver@quarryconnect.test';

BEGIN TRANSACTION;
DELETE auth.UserToRoles WHERE UserId IN (SELECT Id FROM auth.Users WHERE NormalizedEmail = UPPER(@Email));
DELETE auth.Users WHERE NormalizedEmail = UPPER(@Email);
COMMIT TRANSACTION;
