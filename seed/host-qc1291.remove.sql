-- QC-1291 (host): removes what one case of tests/app/qc1291-*.spec.ts made: the 'e2e-qc1291' assignments with their trips,
-- GPS points, messages and history; every ticket of the 'E2E QC-1291 Vendor' with its flags, history and batch; and the
-- invoices and bills those tickets are on. The users, organisations and order made by host-qc1291.apply.sql stay, so the
-- next case starts clean.
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @VendorId int = (SELECT MAX(OrganisationID) FROM auth.Organisations WHERE OrganisationName = N'E2E QC-1291 Vendor');
DECLARE @Assignments TABLE (Id int PRIMARY KEY);
INSERT @Assignments SELECT OrderAssignmentID FROM app.OrderAssignments WHERE Notes LIKE N'e2e-qc1291%';
DECLARE @Trips TABLE (Id int PRIMARY KEY);
INSERT @Trips SELECT TripID FROM app.Trips WHERE OrderAssignmentID_FK IN (SELECT Id FROM @Assignments);
DECLARE @Tickets TABLE (Id int PRIMARY KEY);
INSERT @Tickets SELECT TicketID FROM app.Tickets WHERE VendorID_FK = @VendorId OR TripID_FK IN (SELECT Id FROM @Trips);
DECLARE @Batches TABLE (Id int PRIMARY KEY);
INSERT @Batches SELECT TicketBatchID FROM app.TicketBatches WHERE VendorID_FK = @VendorId;
DECLARE @Invoices TABLE (Id int PRIMARY KEY);
INSERT @Invoices SELECT DISTINCT InvoiceID_FK FROM app.InvoiceRows WHERE TicketID_FK IN (SELECT Id FROM @Tickets);
DECLARE @Bills TABLE (Id int PRIMARY KEY);
INSERT @Bills SELECT DISTINCT BillID_FK FROM app.BillRows WHERE TicketID_FK IN (SELECT Id FROM @Tickets);
DECLARE @Messages TABLE (Id int PRIMARY KEY);
INSERT @Messages SELECT MessageID FROM app.Messages WHERE OrderAssignmentID_FK IN (SELECT Id FROM @Assignments);

BEGIN TRANSACTION;

UPDATE app.Tickets SET TripID_FK = NULL WHERE TicketID IN (SELECT Id FROM @Tickets);
DELETE app.InvoiceRows WHERE InvoiceID_FK IN (SELECT Id FROM @Invoices);
DELETE app.InvoiceHistory WHERE InvoiceID_FK IN (SELECT Id FROM @Invoices);
DELETE app.Invoices WHERE InvoiceID IN (SELECT Id FROM @Invoices);
DELETE app.BillRows WHERE BillID_FK IN (SELECT Id FROM @Bills);
DELETE app.BillHistory WHERE BillID_FK IN (SELECT Id FROM @Bills);
DELETE app.Bills WHERE BillID IN (SELECT Id FROM @Bills);

UPDATE app.Trips SET TicketID_FK = NULL WHERE TripID IN (SELECT Id FROM @Trips) OR TicketID_FK IN (SELECT Id FROM @Tickets);
DELETE app.TicketFlags WHERE TicketID_FK IN (SELECT Id FROM @Tickets);
DELETE app.TicketHistory WHERE TicketID_FK IN (SELECT Id FROM @Tickets);
DELETE app.Tickets WHERE TicketID IN (SELECT Id FROM @Tickets);
IF OBJECT_ID(N'app.TicketBatchHistory', N'U') IS NOT NULL
    DELETE app.TicketBatchHistory WHERE TicketBatchID_FK IN (SELECT Id FROM @Batches);
DELETE app.TicketBatches WHERE TicketBatchID IN (SELECT Id FROM @Batches);

DELETE app.TripGps WHERE TripID_FK IN (SELECT Id FROM @Trips) OR OrderAssignmentID_FK IN (SELECT Id FROM @Assignments);
IF OBJECT_ID(N'app.MessageReplyLinks', N'U') IS NOT NULL
    DELETE app.MessageReplyLinks WHERE MessageID_FK IN (SELECT Id FROM @Messages);
UPDATE app.Messages SET ReplyToMessageID_FK = NULL WHERE ReplyToMessageID_FK IN (SELECT Id FROM @Messages);
DELETE app.Messages WHERE MessageID IN (SELECT Id FROM @Messages);
DELETE app.TripNotes WHERE OrderAssignmentID_FK IN (SELECT Id FROM @Assignments);
DELETE app.OrderAssignmentHistory WHERE OrderAssignmentID_FK IN (SELECT Id FROM @Assignments);
IF OBJECT_ID(N'app.DispatchScheduleSnapshots', N'U') IS NOT NULL
    DELETE app.DispatchScheduleSnapshots WHERE OrderAssignmentID_FK IN (SELECT Id FROM @Assignments);
DELETE app.Trips WHERE TripID IN (SELECT Id FROM @Trips);
UPDATE app.OrderAssignments SET OriginalAssignmentID_FK = NULL, ReassignedToAssignmentID_FK = NULL WHERE OrderAssignmentID IN (SELECT Id FROM @Assignments);
DELETE app.OrderAssignments WHERE OrderAssignmentID IN (SELECT Id FROM @Assignments);

COMMIT TRANSACTION;
