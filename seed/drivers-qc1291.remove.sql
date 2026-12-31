-- QC-1291 (DRIVERS): removes what one case of tests/app/qc1291-*.spec.ts left for the driver e2e.qc1291.driver@example.com:
-- assignments, trips, tickets, commands, messages, GPS points, devices, push tickets and tombstones. The driver and the
-- host link stay.
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @UserUuid uniqueidentifier = (SELECT TOP 1 UserUUID FROM auth.Users WHERE NormalizedEmail = N'E2E.QC1291.DRIVER@EXAMPLE.COM');
DECLARE @Assignments TABLE (Id uniqueidentifier PRIMARY KEY);
INSERT @Assignments SELECT DISTINCT OrderAssignmentUUID FROM app.OrderAssignments WHERE DriverUserUUID = @UserUuid;
DECLARE @Trips TABLE (Id uniqueidentifier PRIMARY KEY);
INSERT @Trips SELECT DISTINCT TripUUID FROM app.Trips WHERE UserUUID = @UserUuid;
DECLARE @Tickets TABLE (Id uniqueidentifier PRIMARY KEY);
INSERT @Tickets SELECT DISTINCT TicketUUID FROM app.Tickets WHERE OrderAssignmentUUID IN (SELECT Id FROM @Assignments) OR TripUUID IN (SELECT Id FROM @Trips);

BEGIN TRANSACTION;

DELETE app.PushTickets WHERE Token IN (SELECT Token FROM app.DeviceTokens WHERE UserUUID = @UserUuid);
DELETE app.DeviceTokens WHERE UserUUID = @UserUuid;
DELETE app.TripGps WHERE OrderAssignmentUUID IN (SELECT Id FROM @Assignments) OR TripUUID IN (SELECT Id FROM @Trips);
DELETE app.DriverCommands WHERE TargetUUID IN (SELECT Id FROM @Assignments) OR TargetUUID IN (SELECT Id FROM @Trips) OR TargetUUID IN (SELECT Id FROM @Tickets);
DELETE app.Tickets WHERE TicketUUID IN (SELECT Id FROM @Tickets);
DELETE app.Messages WHERE OrderAssignmentUUID IN (SELECT Id FROM @Assignments);
DELETE app.Trips WHERE TripUUID IN (SELECT Id FROM @Trips);
DELETE app.SyncTombstones WHERE EntityUUID IN (SELECT Id FROM @Assignments) OR EntityUUID IN (SELECT Id FROM @Trips) OR EntityUUID IN (SELECT Id FROM @Tickets);
DELETE app.OrderAssignments WHERE OrderAssignmentUUID IN (SELECT Id FROM @Assignments);

COMMIT TRANSACTION;
