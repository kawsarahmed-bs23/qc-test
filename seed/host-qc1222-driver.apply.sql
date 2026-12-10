-- QC-1222: the host-side user of the local driver e2e.qc1222.driver@quarryconnect.test: an auth.Users row with the Identity user's
-- Id, UserUUID and password hash (read from [$(IdentityDb)] on the same server), the Driver role, and the organisation of the
-- driver already assigned with vendor 34 / truck 38 (imrandriver01@gmail.com, read only), so the push cases can assign it Jobs.
-- Run identity-qc1222-driver.apply.sql first. Re-running replaces it; host-qc1222-driver.remove.sql deletes it and its rows.
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @Email nvarchar(256) = N'e2e.qc1222.driver@quarryconnect.test';
DECLARE @UserId nvarchar(450), @PasswordHash nvarchar(max);
SELECT @UserId = Id, @PasswordHash = PasswordHash FROM [$(IdentityDb)].auth.Users WHERE NormalizedEmail = UPPER(@Email);
IF @UserId IS NULL
    THROW 50001, 'Run identity-qc1222-driver.apply.sql first: the Identity user is missing.', 1;

DECLARE @OrganisationId int = (SELECT TOP 1 OrganisationIdFk FROM auth.Users WHERE NormalizedEmail = UPPER(N'imrandriver01@gmail.com'));
IF @OrganisationId IS NULL
    SELECT TOP 1 @OrganisationId = u.OrganisationIdFk FROM auth.Users u JOIN auth.UserToRoles r ON r.UserId = u.Id
    WHERE r.RoleName = N'Driver' AND u.OrganisationIdFk IS NOT NULL;

BEGIN TRANSACTION;

DELETE auth.UserToRoles WHERE UserId IN (SELECT Id FROM auth.Users WHERE NormalizedEmail = UPPER(@Email));
DELETE auth.Users WHERE NormalizedEmail = UPPER(@Email);

INSERT auth.Users
(
    Id, UserUUID, UserName, NormalizedUserName, Email, NormalizedEmail, EmailConfirmed, PasswordHash, SecurityStamp, ConcurrencyStamp,
    PhoneNumberConfirmed, TwoFactorEnabled, LockoutEnabled, AccessFailedCount, FirstName, LastName,
    CreateDate, LastLoginDate, LastPasswordChangedDate, OrganisationIdFk, OrganisationLocationIdFk, PasswordResetFlag, IsActive, RejectedEULA, Digest
)
VALUES
(
    @UserId, CONVERT(uniqueidentifier, @UserId), @Email, UPPER(@Email), @Email, UPPER(@Email), 1, @PasswordHash,
    UPPER(REPLACE(CONVERT(nvarchar(36), NEWID()), N'-', N'')), CONVERT(nvarchar(36), NEWID()),
    0, 0, 1, 0, N'E2E', N'QC-1222 Driver',
    SYSDATETIMEOFFSET(), SYSDATETIMEOFFSET(), SYSDATETIMEOFFSET(), @OrganisationId, 0, 0, 1, 0, 0
);

INSERT auth.UserToRoles (UserId, RoleName) VALUES (@UserId, N'Driver');

COMMIT TRANSACTION;
