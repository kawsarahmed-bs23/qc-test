-- QC-1222: deletes the DRIVERS side of the local driver e2e.qc1222.driver@quarryconnect.test: its links, device tokens and their
-- push tickets, its user, role and organisation. Mirror rows the push spec made are removed by drivers-qc918.remove.sql.
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @Email nvarchar(256) = N'e2e.qc1222.driver@quarryconnect.test';
DECLARE @UserId nvarchar(450), @OrganisationId int;
SELECT @UserId = Id, @OrganisationId = OrganisationIdFk FROM auth.Users WHERE NormalizedEmail = UPPER(@Email);

IF @UserId IS NOT NULL
BEGIN
    BEGIN TRANSACTION;
    IF OBJECT_ID(N'app.PushTickets', N'U') IS NOT NULL
        DELETE app.PushTickets WHERE Token IN (SELECT Token FROM app.DeviceTokens WHERE UserUUID = CONVERT(uniqueidentifier, @UserId));
    DELETE app.DeviceTokens WHERE UserUUID = CONVERT(uniqueidentifier, @UserId);
    DELETE app.DriverHostLinks WHERE UserUUID = CONVERT(uniqueidentifier, @UserId);
    DELETE auth.UserToRoles WHERE UserId = @UserId;
    DELETE auth.Users WHERE Id = @UserId;
    DELETE auth.Organisations WHERE OrganisationID = @OrganisationId;
    COMMIT TRANSACTION;
END
