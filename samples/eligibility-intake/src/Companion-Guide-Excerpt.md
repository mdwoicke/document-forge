# Tidewater Data Exchange: Eligibility Companion Guide (Excerpt)

**Receiver:** Harborview Health Plan
**Guide version:** 4.1, effective 1 April 2027
**Section reproduced:** Part 3, File Submission Rules for Harborview Health Plan

This excerpt sets out the rules Tidewater Data Exchange follows when it delivers eligibility files to Harborview Health Plan in the next-generation 300-byte fixed-width layout. Field-level content is defined in the Harborview layout workbook and is not repeated here.

## 3.1 File Naming

Every file delivered to Harborview Health Plan is named using the following pattern:

`HHP_ELIG_<GROUP>_<YYYYMMDD>_<SEQ>.dat`

| Part | Meaning | Rules |
|---|---|---|
| `HHP_ELIG` | Fixed prefix for Harborview eligibility files. | Upper case. Always present. |
| `<GROUP>` | Harborview employer group number. | Exactly 10 characters, left-padded with zeros, for example `0000041872`. Must match the group number in the header record. |
| `<YYYYMMDD>` | Date the clearinghouse created the file. | Must match the file creation date in the header record. |
| `<SEQ>` | Sequence number for the group. | Three digits, `001` to `999`. Increases by one for each file sent for the group and does not reset at the start of a day or year. After `999` it returns to `001`. |
| `.dat` | Extension. | Lower case. |

Example: `HHP_ELIG_0000041872_20270412_037.dat`

A file whose name does not follow this pattern is not a valid submission. Tidewater Data Exchange never sends test files to the production folder; test files carry the environment indicator `T` in the header and go to the test endpoint only.

## 3.2 Transmission

- Files are delivered by SFTP using key-based authentication. Password authentication is not used.
- Each employer group has its own inbound folder under `/inbound/<GROUP>/` on the Harborview SFTP server.
- Tidewater Data Exchange writes each file under a temporary name ending in `.part` and renames it to its final name once the transfer is complete. The receiver must ignore `.part` files.
- Files are not compressed and are not separately encrypted; protection in transit is provided by the SFTP session.

## 3.3 Transmission Windows

| Window | Times (Eastern Time) | What is sent |
|---|---|---|
| Morning | 05:30 to 09:00, Monday to Friday | Change-only files received from employers overnight. |
| Midday | 12:00 to 13:30, Monday to Friday | Change-only files received from employers during the morning. |
| Evening | 18:00 to 21:00, Monday to Friday | Full files and any late change-only files. |
| Saturday | 08:00 to 12:00 | Full files only, by arrangement with the employer group. |

Tidewater Data Exchange does not transmit on Sundays. On days when the clearinghouse is closed, files are held and sent in the next morning window. The clearinghouse holiday list is published on its customer portal each November and may differ from the receiver's own holidays.

## 3.4 Size Limits

- A single file will not exceed 150 MB.
- Employers sending more than 500,000 detail records in a full file are split by Tidewater Data Exchange into several files with consecutive sequence numbers.

## 3.5 Record Structure and Control Totals

Every file has exactly one header record (`HDR`), one or more detail records (`DTL`) and exactly one trailer record (`TRL`). Every record is 300 bytes followed by a carriage return and line feed.

The trailer carries the following control values, which the receiver should use to confirm the file is complete:

| Trailer value | How it is calculated |
|---|---|
| Total record count | Number of records in the file, including the header and trailer. |
| Detail record count | Number of `DTL` records. |
| Addition, change and termination counts | Number of `DTL` records with maintenance type code `A`, `C` and `T`. The three counts add up to the detail record count. |
| Control total | Sum of the coverage effective dates of all `DTL` records, each read as an eight-digit number (CCYYMMDD), right-justified and zero-filled to 15 digits. |
| File control number | Same value as in the header. Unique for each file sent for a group. |

If a file is regenerated because of a problem, it is sent with a new sequence number and a new file control number.

## 3.6 Resubmissions

When the receiver rejects a whole file, Tidewater Data Exchange contacts the employer group, obtains corrected data and sends a complete replacement file. The clearinghouse does not send partial files containing only corrected records. A replacement file has a new sequence number and file control number, and the header carries the file control number of the file it replaces in the Replaces Control Number field.

## 3.7 Receiver Responses

Tidewater Data Exchange can accept a response file from the receiver in its outbound folder `/outbound/<GROUP>/` on the clearinghouse SFTP server. The content of any response file is agreed separately with each receiver and is outside the scope of this guide.

## 3.8 Contacts

- Production support: Tidewater Data Exchange Operations Desk, staffed 05:00 to 21:00 Eastern Time, Monday to Friday.
- Account management: Tidewater Data Exchange Account Manager for Harborview Health Plan.
