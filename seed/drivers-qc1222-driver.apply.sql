-- QC-1222: the DRIVERS side of the local driver e2e.qc1222.driver@quarryconnect.test ($(UserId)): a Driver organisation
-- ('E2E QC-1222 Driver'), its auth.Users row with the Driver role, and an active link to the host $(HostUuid) with SyncRequestedAt
-- NULL (the Drivers API's resync sweep then asks that host for the driver's work). Re-running replaces it;
-- drivers-qc1222-driver.remove.sql deletes it with every mirror row, device and push ticket of the driver.
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @UserId nvarchar(450) = LOWER(N'$(UserId)');
DECLARE @UserUuid uniqueidentifier = CONVERT(uniqueidentifier, @UserId);
DECLARE @HostUuid uniqueidentifier = CONVERT(uniqueidentifier, N'$(HostUuid)');
DECLARE @Email nvarchar(256) = N'e2e.qc1222.driver@quarryconnect.test';
DECLARE @DriverRoleType uniqueidentifier = (SELECT TOP 1 RoleTypeId FROM auth.RoleTypes WHERE RoleType = N'Driver');
DECLARE @DriverRole nvarchar(450) = (SELECT TOP 1 Id FROM auth.Roles WHERE NormalizedName = N'DRIVER');

IF NOT EXISTS (SELECT 1 FROM app.Hosts WHERE HostUUID = @HostUuid AND Active = 1)
    THROW 50001, 'The host is not an active host in DRIVERS.', 1;

BEGIN TRANSACTION;

DELETE app.DriverHostLinks WHERE UserUUID = @UserUuid;
DELETE auth.UserToRoles WHERE UserId = @UserId;
DECLARE @OldOrganisation int = (SELECT OrganisationIdFk FROM auth.Users WHERE Id = @UserId OR NormalizedEmail = UPPER(@Email));
DELETE auth.Users WHERE Id = @UserId OR NormalizedEmail = UPPER(@Email);
DELETE auth.Organisations WHERE OrganisationID = @OldOrganisation;

INSERT auth.Organisations (OrganisationName, OrganisationShortName, RoleTypeIdFk, UpdatedBy)
VALUES (N'E2E QC-1222 Driver', N'EQ', @DriverRoleType, N'e2e');
DECLARE @OrganisationId int = SCOPE_IDENTITY();

INSERT auth.Users (Id, UserUUID, UserName, NormalizedUserName, Email, NormalizedEmail, FirstName, LastName, OrganisationIdFk, CreateDate, RejectedEULA, IsActive)
VALUES (@UserId, @UserUuid, @Email, UPPER(@Email), @Email, UPPER(@Email), N'E2E', N'QC-1222 Driver', @OrganisationId, GETUTCDATE(), 0, 1);

IF @DriverRole IS NOT NULL
    INSERT auth.UserToRoles (UserId, RoleId) VALUES (@UserId, @DriverRole);

INSERT app.DriverHostLinks (UserUUID, HostUUID, DriverName, CreatedBy, UpdatedBy)
VALUES (@UserUuid, @HostUuid, N'E2E QC-1222 Driver', N'e2e', N'e2e');

COMMIT TRANSACTION;
