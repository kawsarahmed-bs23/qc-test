-- QC-1291: three local Identity logins for the ticket correction cases (tests/app/qc1291-*.spec.ts): a Driver, a Vendor and
-- a Billing (Accounting) user. Each signs in with the password of $(SourceEmail): its PasswordHash is copied, which works
-- because an ASP.NET Identity hash carries its own salt. Re-running keeps the existing rows.
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @PasswordHash nvarchar(max) = (SELECT PasswordHash FROM auth.Users WHERE NormalizedEmail = UPPER(N'$(SourceEmail)'));
IF @PasswordHash IS NULL
    THROW 50002, 'The source test account does not exist or has no password.', 1;

DECLARE @Users TABLE (Email nvarchar(256), LastName nvarchar(50));
INSERT @Users VALUES (N'e2e.qc1291.driver@example.com', N'QC-1291 Driver'), (N'e2e.qc1291.vendor@example.com', N'QC-1291 Vendor'),
    (N'e2e.qc1291.billing@example.com', N'QC-1291 Billing');

INSERT auth.Users
(
    Id, UserUUID, UserName, NormalizedUserName, Email, NormalizedEmail, EmailConfirmed, PasswordHash, SecurityStamp, ConcurrencyStamp,
    PhoneNumberConfirmed, TwoFactorEnabled, LockoutEnabled, AccessFailedCount, FirstName, LastName,
    LastLoginDate, LastPasswordChangedDate, PasswordResetFlag, IsActive
)
SELECT i.Id, CONVERT(uniqueidentifier, i.Id), u.Email, UPPER(u.Email), u.Email, UPPER(u.Email), 1, @PasswordHash,
    UPPER(REPLACE(CONVERT(nvarchar(36), NEWID()), N'-', N'')), CONVERT(nvarchar(36), NEWID()),
    0, 0, 1, 0, N'E2E', u.LastName, SYSDATETIMEOFFSET(), SYSDATETIMEOFFSET(), 0, 1
FROM @Users u CROSS APPLY (SELECT LOWER(CONVERT(nvarchar(36), NEWID())) AS Id) i
WHERE NOT EXISTS (SELECT 1 FROM auth.Users x WHERE x.NormalizedEmail = UPPER(u.Email));
