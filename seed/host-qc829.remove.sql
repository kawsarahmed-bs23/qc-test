-- QC-829: removes everything host-qc829-driver.apply.sql added to the host database for e2e.qc829.*@quarryconnect.test
-- drivers, and everything the sync cases (tests/26-driver-sync.spec.ts) made from it: the mirror subscription, change rows
-- and command receipts, the order and its assignments (including the one SYNC-05 soft-deletes and the one it moves to the
-- second driver), trips, GPS points, tickets (with their history), messages, notes and history rows,
-- then the auth.Users row with its role, sign-in history, refresh tokens and sessions.
-- The subscription goes first, so the QC-825 triggers write no change rows while the rest is deleted.
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @Marker nvarchar(50) = N'e2e-qc829';

DECLARE @Users TABLE (Id nvarchar(450) PRIMARY KEY);
INSERT @Users SELECT Id FROM auth.Users WHERE NormalizedEmail LIKE N'E2E.QC829.%@QUARRYCONNECT.TEST';

DECLARE @Assignments TABLE (Id int PRIMARY KEY);
INSERT @Assignments SELECT OrderAssignmentID FROM app.OrderAssignments WHERE DriverUserID_FK IN (SELECT Id FROM @Users);

DECLARE @Orders TABLE (Id int PRIMARY KEY);
INSERT @Orders SELECT DISTINCT o.OrderID FROM app.Orders o
WHERE o.Notes = @Marker AND o.OrderID IN (SELECT OrderID_FK FROM app.OrderAssignments WHERE OrderAssignmentID IN (SELECT Id FROM @Assignments));

DECLARE @Trips TABLE (Id int PRIMARY KEY);
INSERT @Trips SELECT TripID FROM app.Trips WHERE OrderAssignmentID_FK IN (SELECT Id FROM @Assignments);

DECLARE @Tickets TABLE (Id int PRIMARY KEY);
INSERT @Tickets SELECT TicketID FROM app.Tickets
WHERE TripID_FK IN (SELECT Id FROM @Trips)
   OR TicketID IN (SELECT TicketID_FK FROM app.Trips WHERE TripID IN (SELECT Id FROM @Trips) AND TicketID_FK IS NOT NULL)
   OR UserID_FK IN (SELECT Id FROM @Users);

DECLARE @Messages TABLE (Id int PRIMARY KEY);
INSERT @Messages SELECT MessageID FROM app.Messages
WHERE OrderAssignmentID_FK IN (SELECT Id FROM @Assignments) OR DriverUserID_FK IN (SELECT Id FROM @Users);

BEGIN TRANSACTION;

IF OBJECT_ID(N'app.DriverMirrorSubscriptions', N'U') IS NOT NULL
    DELETE app.DriverMirrorSubscriptions WHERE UserID_FK IN (SELECT Id FROM @Users);
IF OBJECT_ID(N'app.DriverMirrorChanges', N'U') IS NOT NULL
    DELETE app.DriverMirrorChanges WHERE UserID_FK IN (SELECT Id FROM @Users) OR OrderAssignmentID_FK IN (SELECT Id FROM @Assignments);
IF OBJECT_ID(N'app.DriverCommandReceipts', N'U') IS NOT NULL
    DELETE app.DriverCommandReceipts WHERE UserID_FK IN (SELECT Id FROM @Users);

DELETE app.TripGps WHERE TripID_FK IN (SELECT Id FROM @Trips) OR OrderAssignmentID_FK IN (SELECT Id FROM @Assignments);
UPDATE app.Trips SET TicketID_FK = NULL WHERE TripID IN (SELECT Id FROM @Trips) AND TicketID_FK IS NOT NULL;
DELETE app.TicketHistory WHERE TicketID_FK IN (SELECT Id FROM @Tickets);
DELETE app.Tickets WHERE TicketID IN (SELECT Id FROM @Tickets);
UPDATE app.Tickets SET InvoiceID_FK = 0 WHERE InvoiceID_FK IN (SELECT InvoiceID FROM app.Invoices WHERE InvoiceDocName = @Marker);
DELETE app.Invoices WHERE InvoiceDocName = @Marker AND NOT EXISTS (SELECT 1 FROM app.InvoiceRows r WHERE r.InvoiceID_FK = app.Invoices.InvoiceID);
DELETE app.TicketBatches WHERE UserID_FK IN (SELECT Id FROM @Users);

UPDATE app.Messages SET ReplyToMessageID_FK = NULL WHERE ReplyToMessageID_FK IN (SELECT Id FROM @Messages);
DELETE app.MessageReplyLinks WHERE MessageID_FK IN (SELECT Id FROM @Messages);
DELETE app.Messages WHERE MessageID IN (SELECT Id FROM @Messages);

DELETE app.TripNotes WHERE OrderAssignmentID_FK IN (SELECT Id FROM @Assignments);
DELETE app.OrderAssignmentHistory WHERE OrderAssignmentID_FK IN (SELECT Id FROM @Assignments);
DELETE app.DispatchScheduleSnapshots WHERE OrderAssignmentID_FK IN (SELECT Id FROM @Assignments);
DELETE app.Trips WHERE TripID IN (SELECT Id FROM @Trips);
UPDATE app.OrderAssignments SET OriginalAssignmentID_FK = NULL, ReassignedToAssignmentID_FK = NULL WHERE OrderAssignmentID IN (SELECT Id FROM @Assignments);
DELETE app.OrderAssignments WHERE OrderAssignmentID IN (SELECT Id FROM @Assignments);
DELETE app.OrderHistory WHERE OrderID_FK IN (SELECT Id FROM @Orders);
DELETE app.Orders WHERE OrderID IN (SELECT Id FROM @Orders);
IF OBJECT_ID(N'app.DriverSyncTombstones') IS NOT NULL
    EXEC (N'DELETE t FROM app.DriverSyncTombstones t JOIN auth.Users u ON u.Id = t.DriverUserID_FK WHERE u.NormalizedEmail LIKE N''E2E.QC829.%@QUARRYCONNECT.TEST''');

DELETE app.IdentitySessions WHERE UserID_FK IN (SELECT Id FROM @Users);
DELETE app.ThemeSettings WHERE UserID_FK IN (SELECT Id FROM @Users);
DELETE auth.AccessLogs WHERE UserId IN (SELECT Id FROM @Users);
DELETE auth.LoginHistories WHERE UserId IN (SELECT Id FROM @Users);
IF OBJECT_ID(N'auth.PasswordHistories', N'U') IS NOT NULL
    DELETE auth.PasswordHistories WHERE UserId IN (SELECT Id FROM @Users);
DELETE auth.RefreshTokens WHERE UserId IN (SELECT Id FROM @Users);
DELETE auth.UserSignedEULAs WHERE UserId IN (SELECT Id FROM @Users);
DELETE auth.UserClaims WHERE UserId IN (SELECT Id FROM @Users);
IF OBJECT_ID(N'auth.UserLogins', N'U') IS NOT NULL
    DELETE auth.UserLogins WHERE UserId IN (SELECT Id FROM @Users);
DELETE auth.UserTokens WHERE UserId IN (SELECT Id FROM @Users);
DELETE auth.UserToRoles WHERE UserId IN (SELECT Id FROM @Users);
DELETE auth.Users WHERE Id IN (SELECT Id FROM @Users);

COMMIT TRANSACTION;
