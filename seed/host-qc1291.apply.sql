-- QC-1291 (host): the world for tests/app/qc1291-*.spec.ts: a vendor organisation 'E2E QC-1291 Vendor' with the truck
-- 'E2E QC-1291 Truck', the host users of the three Identity logins (Driver on the truck, Vendor on the vendor, Accounting
-- on the host organisation; live Terms of Use signed, for these three and for the test admin $(AdminEmail)), and one 'e2e-qc1291 order' copied from order $(SourceOrder) that runs from
-- two weeks before $(Today) to the day after. Run identity-qc1291.apply.sql first. Safe to run again.
-- Prints WORLD:<order>,<job>,<vendor>,<truck>,<driverUserId>.
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @Today date = '$(Today)';
DECLARE @HostOrganisationId int = TRY_CONVERT(int, (SELECT TOP 1 PropertyValue FROM app.EnvironmentSetting WHERE PropertyName = N'HostOrganisationId'));
DECLARE @VendorType varchar(50) = (SELECT TOP 1 LOWER(CONVERT(varchar(50), RoleTypeId)) FROM auth.RoleTypes WHERE RoleType = N'Vendor');
DECLARE @TruckType varchar(50) = (SELECT TOP 1 LOWER(CONVERT(varchar(50), RoleTypeId)) FROM auth.RoleTypes WHERE RoleType = N'Truck');

BEGIN TRANSACTION;

DECLARE @VendorId int = (SELECT MAX(OrganisationID) FROM auth.Organisations WHERE OrganisationName = N'E2E QC-1291 Vendor');
IF @VendorId IS NULL
BEGIN
    INSERT auth.Organisations (ParentOrganisationIdFk, OrganisationName, OrganisationShortName, CountryClassIdFk, RejectedEULA, RoleTypeIdFk, ReadOnly, UpdatedOn, UpdatedBy, IsActive)
    VALUES (@HostOrganisationId, N'E2E QC-1291 Vendor', 'E2E1291V', 0, 0, @VendorType, 0, GETUTCDATE(), N'e2e-qc1291', 1);
    SET @VendorId = SCOPE_IDENTITY();
END

DECLARE @TruckId int = (SELECT MAX(OrganisationID) FROM auth.Organisations WHERE OrganisationName = N'E2E QC-1291 Truck');
IF @TruckId IS NULL
BEGIN
    INSERT auth.Organisations (ParentOrganisationIdFk, OrganisationName, OrganisationShortName, CountryClassIdFk, RejectedEULA, RoleTypeIdFk, ReadOnly, UpdatedOn, UpdatedBy, IsActive)
    VALUES (@VendorId, N'E2E QC-1291 Truck', 'E2E1291T', 0, 0, @TruckType, 0, GETUTCDATE(), N'e2e-qc1291', 1);
    SET @TruckId = SCOPE_IDENTITY();
END

DECLARE @Users TABLE (Email nvarchar(256), RoleName nvarchar(50), OrganisationId int, LastName nvarchar(50));
INSERT @Users VALUES (N'e2e.qc1291.driver@example.com', N'Driver', @TruckId, N'QC-1291 Driver'),
    (N'e2e.qc1291.vendor@example.com', N'Vendor', @VendorId, N'QC-1291 Vendor'),
    (N'e2e.qc1291.billing@example.com', N'Accounting', @HostOrganisationId, N'QC-1291 Billing');

INSERT auth.Users
(
    Id, UserUUID, UserName, NormalizedUserName, Email, NormalizedEmail, EmailConfirmed, PasswordHash, SecurityStamp, ConcurrencyStamp,
    PhoneNumberConfirmed, TwoFactorEnabled, LockoutEnabled, AccessFailedCount, FirstName, LastName,
    CreateDate, LastLoginDate, LastPasswordChangedDate, OrganisationIdFk, OrganisationLocationIdFk, PasswordResetFlag, IsActive, RejectedEULA, Digest
)
SELECT i.Id, i.UserUUID, u.Email, UPPER(u.Email), u.Email, UPPER(u.Email), 1, i.PasswordHash,
    UPPER(REPLACE(CONVERT(nvarchar(36), NEWID()), N'-', N'')), CONVERT(nvarchar(36), NEWID()),
    0, 0, 1, 0, N'E2E', u.LastName, SYSDATETIMEOFFSET(), SYSDATETIMEOFFSET(), SYSDATETIMEOFFSET(), u.OrganisationId, 0, 0, 1, 0, 0
FROM @Users u JOIN [$(IdentityDb)].auth.Users i ON i.NormalizedEmail = UPPER(u.Email)
WHERE NOT EXISTS (SELECT 1 FROM auth.Users x WHERE x.NormalizedEmail = UPPER(u.Email));

INSERT auth.UserToRoles (UserId, RoleName)
SELECT x.Id, u.RoleName FROM @Users u JOIN auth.Users x ON x.NormalizedEmail = UPPER(u.Email)
WHERE NOT EXISTS (SELECT 1 FROM auth.UserToRoles r WHERE r.UserId = x.Id AND r.RoleName = u.RoleName);

INSERT auth.UserSignedEULAs (UserId, UserEULADocId, EULAVersion, CreatedDate)
SELECT x.Id, d.UserEULADocId, d.Version, SYSDATETIME()
FROM (SELECT Email FROM @Users UNION SELECT N'$(AdminEmail)') u JOIN auth.Users x ON x.NormalizedEmail = UPPER(u.Email)
CROSS JOIN (SELECT UserEULADocId, Version FROM auth.UserEULADocs WHERE IsLive = 1) d
WHERE NOT EXISTS (SELECT 1 FROM auth.UserSignedEULAs s WHERE s.UserId = x.Id AND s.UserEULADocId = d.UserEULADocId);

DECLARE @OrderId int = (SELECT MAX(OrderID) FROM app.Orders WHERE Notes = N'e2e-qc1291 order');
IF @OrderId IS NULL
BEGIN
    INSERT app.Orders (Created, Updated, Active, JobID_FK, DispatcherUserID_FK, AreaID_FK, TruckTypeID_FK, TrucksNeeded, OrderStartDate, OrderEndDate,
                       TimeWindowStart, TimeWindowEnd, LoadsPerTruck, EstimatedTripMins, IsQuote, Notes, FulfillmentType, OrderQuantity, UnitID_FK,
                       OrderStatusID_FK, OrderUUID)
    SELECT GETUTCDATE(), GETUTCDATE(), 1, JobID_FK, DispatcherUserID_FK, AreaID_FK, TruckTypeID_FK, TrucksNeeded, DATEADD(day, -14, @Today), DATEADD(day, 1, @Today),
           TimeWindowStart, TimeWindowEnd, LoadsPerTruck, EstimatedTripMins, 0, N'e2e-qc1291 order', FulfillmentType, OrderQuantity, UnitID_FK, 1, NEWID()
    FROM app.Orders WHERE OrderID = $(SourceOrder);
    SET @OrderId = SCOPE_IDENTITY();
END
UPDATE app.Orders SET OrderStartDate = DATEADD(day, -14, @Today), OrderEndDate = DATEADD(day, 1, @Today) WHERE OrderID = @OrderId;

COMMIT TRANSACTION;

SELECT CONCAT('WORLD:', @OrderId, ',', o.JobID_FK, ',', @VendorId, ',', @TruckId, ',', (SELECT Id FROM auth.Users WHERE NormalizedEmail = N'E2E.QC1291.DRIVER@EXAMPLE.COM'))
FROM app.Orders o WHERE o.OrderID = @OrderId;
