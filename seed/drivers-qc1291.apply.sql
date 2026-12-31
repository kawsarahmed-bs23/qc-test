-- QC-1291 (DRIVERS): the Driver side of e2e.qc1291.driver@example.com ($(UserId)): a Driver organisation, its auth.Users row
-- and an active link to the host $(HostUuid). Safe to run again.
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @UserId nvarchar(450) = LOWER(N'$(UserId)');
DECLARE @Email nvarchar(256) = N'e2e.qc1291.driver@example.com';

BEGIN TRANSACTION;

IF NOT EXISTS (SELECT 1 FROM auth.Users WHERE Id = @UserId)
BEGIN
    INSERT auth.Organisations (OrganisationName, OrganisationShortName, RoleTypeIdFk, UpdatedBy)
    SELECT N'E2E QC-1291 Driver', N'EQ', (SELECT TOP 1 RoleTypeId FROM auth.RoleTypes WHERE RoleType = N'Driver'), N'e2e';
    INSERT auth.Users (Id, UserUUID, UserName, NormalizedUserName, Email, NormalizedEmail, FirstName, LastName, OrganisationIdFk, CreateDate, RejectedEULA, IsActive)
    VALUES (@UserId, CONVERT(uniqueidentifier, @UserId), @Email, UPPER(@Email), @Email, UPPER(@Email), N'E2E', N'QC-1291 Driver', SCOPE_IDENTITY(), GETUTCDATE(), 0, 1);
    INSERT auth.UserToRoles (UserId, RoleId) SELECT @UserId, Id FROM auth.Roles WHERE NormalizedName = N'DRIVER';
END

IF NOT EXISTS (SELECT 1 FROM app.DriverHostLinks WHERE UserUUID = CONVERT(uniqueidentifier, @UserId))
    INSERT app.DriverHostLinks (UserUUID, HostUUID, DriverName, CreatedBy, UpdatedBy)
    VALUES (CONVERT(uniqueidentifier, @UserId), CONVERT(uniqueidentifier, N'$(HostUuid)'), N'E2E QC-1291 Driver', N'e2e', N'e2e');

COMMIT TRANSACTION;
