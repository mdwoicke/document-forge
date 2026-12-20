// Synthetic fixture files for intake tests. Everything here is invented: Bluefen Valley Health Plan,
// the Ledgerline enrollment platform and every person, number and file name are fictional.
import { Document, Packer, Paragraph, HeadingLevel, Table, TableRow, TableCell, TextRun } from 'docx';
import ExcelJS from 'exceljs';
import JSZip from 'jszip';
import PDFDocument from 'pdfkit';
import { deflateRaw } from 'pako';

const cell = (t: string) => new TableCell({ children: [new Paragraph(t)] });

export async function brdDocx(): Promise<Buffer> {
  const doc = new Document({
    sections: [{
      children: [
        new Paragraph({ text: 'Bluefen Valley Health Plan Eligibility Intake BRD', heading: HeadingLevel.TITLE }),
        new Paragraph({ text: '1. Introduction', heading: HeadingLevel.HEADING_1 }),
        new Paragraph('This business requirements document describes how Bluefen Valley Health Plan receives the daily eligibility file from employer groups.'),
        new Paragraph({ text: '1.1 Business Objectives', heading: HeadingLevel.HEADING_2 }),
        new Paragraph('Members must be active in the Ledgerline enrollment platform within one business day of receipt. Manual keying should fall by 80 percent.'),
        new Paragraph({ text: '1.2 Stakeholders', heading: HeadingLevel.HEADING_2 }),
        new Paragraph({ text: 'Enrollment Operations Lead', bullet: { level: 0 } }),
        new Paragraph({ text: 'Employer Group Account Manager', bullet: { level: 0 } }),
        new Paragraph({ text: '2. Business Requirements', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({ text: '2.1 Eligibility', heading: HeadingLevel.HEADING_2 }),
        new Paragraph({ children: [new TextRun('BR-014 The plan shall load the file ELIG_YYYYMMDD.dat by 6:00 a.m. each business day. '), new TextRun({ text: 'The file arrives from the sponsor, e.g. Northwind Schools, over SFTP.', bold: true })] }),
        new Table({ rows: [
          new TableRow({ children: [cell('Req ID'), cell('Requirement'), cell('Priority')] }),
          new TableRow({ children: [cell('BR-015'), cell('Reject a record without a subscriber id.'), cell('Must')] }),
          new TableRow({ children: [cell('BR-016'), cell('Send an acknowledgement within 2 hours.'), cell('Should')] }),
        ] }),
        new Paragraph('3.2 Error Handling'),
        new Paragraph('Rejected records are returned to the employer group in the error report.'),
      ],
    }],
  });
  return Packer.toBuffer(doc);
}

export const FRD_MD = `# Functional Requirements Document

## 3.1 Use Case: Receive Eligibility File

Actors: Ledgerline intake service, employer group.

Preconditions: the SFTP folder is reachable.

1. The system shall poll the inbound folder every 15 minutes.
2. The system shall validate the header record before loading detail records.
3. The system shall reject a file whose trailer count does not match.

| Req ID | Requirement | Priority |
|---|---|---|
| FR-001 | The system shall log every file received. | Must |
| FR-002 | The system must notify the account manager of a rejected file. | Should |

## 3.2 Non-Functional Requirements

- The system shall process 50,000 records in under 10 minutes.
`;

export async function requirementsXlsx(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('Requirements');
  ws.addRow(['Capability #', 'Requirement Description', 'Priority']);
  ws.addRow([2, 'Eligibility file intake', 'Must']);
  ws.addRow([2.1, 'Receive the daily file from each employer group', 'Must']);
  ws.addRow([2.2, 'Validate each record against the layout', 'Must']);
  ws.addRow(['2.3', { richText: [{ text: 'Send an ' }, { text: 'acknowledgement', font: { bold: true } }] }, 'Should']);
  const notes = wb.addWorksheet('Notes');
  notes.addRow(['Note']);
  notes.addRow(['Owner is the Enrollment Operations Lead.']);
  wb.addWorksheet('Empty');
  return Buffer.from(await wb.xlsx.writeBuffer());
}

export const LAYOUT_CSV = `Field Name,Start,End,Length,Type,Notes
Record Type,1,1,1,Alpha,"Always ""D"" for detail"
Member ID,2,10,9,Alphanumeric,Required
Date of Birth,11,18,8,Date,CCYYMMDD
Subscriber SSN,19,27,9,Numeric,Required
`;

export const SPEC_TEMPLATE_TXT = `TECHNICAL SPECIFICATION TEMPLATE

1. Overview
This template is the prior version of the eligibility intake specification.

2. Interfaces
Describe the inbound SFTP interface and the acknowledgement file.

3. Processing Logic
Describe each validation step in order.

4. Error Handling
List each error code and the action taken.
`;

export const MEETING_TXT = `Eligibility Intake Working Session

Attendees: Enrollment Operations Lead, Integration Analyst, QA Lead

Agenda
- Review the layout changes
- Agree the cut-over date

Action Items
- Integration Analyst to confirm the trailer record format.
- QA Lead to draft negative tests.
`;

export const COMPANION_TXT = `Bluefen Valley Health Plan 834 Companion Guide

This companion guide supplements the X12 834 transaction set for trading partners.
The INS segment carries the maintenance type code. Loop 2000 holds member level detail.
`;

// ---- draw.io

export const DRAWIO_MODEL = `<mxGraphModel><root>
<mxCell id="0"/><mxCell id="1" parent="0"/>
<mxCell id="a" value="Receive &lt;b&gt;eligibility&lt;/b&gt; file" vertex="1" parent="1"/>
<mxCell id="b" value="Validate layout" vertex="1" parent="1"/>
<object id="c" label="Load to Ledgerline&lt;br&gt;platform"><mxCell vertex="1" parent="1"/></object>
<mxCell id="e1" value="" edge="1" source="a" target="b" parent="1"/>
<mxCell id="e2" value="valid" edge="1" source="b" target="c" parent="1"/>
</root></mxGraphModel>`;

export function drawioPlain(): string {
  return `<mxfile host="test"><diagram id="p1" name="Current State">${DRAWIO_MODEL}</diagram></mxfile>`;
}

export function drawioCompressed(): string {
  const encoded = encodeURIComponent(DRAWIO_MODEL);
  const deflated = deflateRaw(new TextEncoder().encode(encoded));
  const b64 = Buffer.from(deflated).toString('base64');
  return `<mxfile host="test"><diagram id="p1" name="Current State">${b64}</diagram></mxfile>`;
}

// ---- vsdx

export async function minimalVsdx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  zip.file('visio/pages/pages.xml', '<?xml version="1.0"?><Pages><Page ID="0" NameU="As-Is Intake" Name="As-Is Intake"/></Pages>');
  zip.file('visio/pages/page1.xml', `<?xml version="1.0" encoding="utf-8"?>
<PageContents xmlns="http://schemas.microsoft.com/office/visio/2012/main">
  <Shapes>
    <Shape ID="1" Type="Shape"><Text><cp IX="0"/>Employer sends file</Text></Shape>
    <Shape ID="2" Type="Group"><Text>Intake team</Text>
      <Shapes><Shape ID="3" Type="Shape"><Text>Key records by hand</Text></Shape></Shapes>
    </Shape>
    <Shape ID="4" Type="Shape"><Text>Connector label</Text></Shape>
  </Shapes>
  <Connects>
    <Connect FromSheet="4" FromCell="BeginX" ToSheet="1" ToCell="PinX"/>
    <Connect FromSheet="4" FromCell="EndX" ToSheet="3" ToCell="PinX"/>
  </Connects>
</PageContents>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

// ---- pdf

export function pdf(lines: string[]): Promise<Buffer> {
  return new Promise((resolve) => {
    const d = new PDFDocument();
    const chunks: Buffer[] = [];
    d.on('data', (c: Buffer) => chunks.push(c));
    d.on('end', () => resolve(Buffer.concat(chunks)));
    for (const l of lines) d.text(l);
    d.end();
  });
}

export function emptyPdf(): Promise<Buffer> {
  return new Promise((resolve) => {
    const d = new PDFDocument();
    const chunks: Buffer[] = [];
    d.on('data', (c: Buffer) => chunks.push(c));
    d.on('end', () => resolve(Buffer.concat(chunks)));
    d.rect(100, 100, 200, 100).fill('#888888');
    d.end();
  });
}
