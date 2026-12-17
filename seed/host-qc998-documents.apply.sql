-- QC-998: a throwaway unlocked Bill and Invoice ('e2e-qc998 bill' / 'e2e-qc998 invoice') holding ticket $(TicketId), for
-- the Bill and Invoice lock cases in tests/drivers/host-change-sync.spec.ts. Both copy the ticket's Job, Vendor and Truck
-- and the Job's Customer (with the first active payment terms), and the ticket is marked Billed and Invoiced on them.
-- host-qc998.remove.sql deletes both.
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @TicketId int = $(TicketId);
DECLARE @Today date = '$(Today)';
DECLARE @Bill TABLE (Id int);
DECLARE @Invoice TABLE (Id int);

IF NOT EXISTS (SELECT 1 FROM app.Tickets WHERE TicketID = @TicketId AND Active = 1)
    THROW 50001, 'The QC-998 ticket is not there.', 1;

BEGIN TRANSACTION;

INSERT app.Bills (Created, Updated, JobID_FK, VendorID_FK, TruckID_FK, EnteredByUserID_FK, BillDate, BillDueDate, BillTotal, BillDocName)
OUTPUT inserted.BillID INTO @Bill (Id)
SELECT GETUTCDATE(), GETUTCDATE(), t.JobID_FK, t.VendorID_FK, t.TruckID_FK, t.CreatedByUserID_FK, @Today, @Today, 0, 'e2e-qc998 bill'
FROM app.Tickets t
WHERE t.TicketID = @TicketId;

INSERT app.Invoices (Created, Updated, JobID_FK, CustomerID_FK, EnteredByUserID_FK, InvoiceDate, InvoiceDueDate, PaymentsApplied, InvoiceBalance,
                     InvoiceDocName, InvoiceTermsID_FK)
OUTPUT inserted.InvoiceID INTO @Invoice (Id)
SELECT GETUTCDATE(), GETUTCDATE(), t.JobID_FK, j.CustomerID_FK, t.CreatedByUserID_FK, @Today, @Today, 0, 0, 'e2e-qc998 invoice',
       (SELECT MIN(TermID) FROM app.List_Terms WHERE Active = 1)
FROM app.Tickets t
JOIN app.Jobs j ON j.JobID = t.JobID_FK
WHERE t.TicketID = @TicketId;

UPDATE app.Tickets
SET BillID_FK = (SELECT Id FROM @Bill), Billed = 1, InvoiceID_FK = (SELECT Id FROM @Invoice), Invoiced = 1
WHERE TicketID = @TicketId;

COMMIT TRANSACTION;

SELECT CONCAT('BILL:', (SELECT Id FROM @Bill), ' INVOICE:', (SELECT Id FROM @Invoice));
