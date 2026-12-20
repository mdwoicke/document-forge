# Requirements Capability Map workbook: side source

The "Requirements" sheet is built from BRD version 1.0 (every requirement row in sections 7 to 10, with its priority) plus the rows below. The "Capability Map" sheet is built from BRD section 6.

## Capability for requirements outside section 7

| Req ID | Sub-capability |
|---|---|
| NFR-001 | 4.2 |
| NFR-002 | 7.1 |
| NFR-003 | 7.2 |
| NFR-004 | 7.3 |
| NFR-005 | 7.3 |
| NFR-006 | 4.2 |
| DR-001 | 2.1 |
| DR-002 | 2.2 |
| DR-003 | 7.3 |
| IR-001 | 1.1 |
| IR-002 | 6.1 |
| IR-003 | 6.2 |

## Owner role by sub-capability

| Sub-capability | Owner role |
|---|---|
| 1.1 | Integration Lead, Meridian Enrollment Hub |
| 1.2 | Integration Lead, Meridian Enrollment Hub |
| 1.3 | Enrollment Operations Manager |
| 2.1 | Integration Lead, Meridian Enrollment Hub |
| 2.2 | Integration Lead, Meridian Enrollment Hub |
| 2.3 | Enrollment Operations Manager |
| 3.1 | Technical Lead, Core Systems |
| 3.2 | Technical Lead, Core Systems |
| 3.3 | Technical Lead, Core Systems |
| 4.1 | Technical Lead, Core Systems |
| 4.2 | Technical Lead, Core Systems |
| 4.3 | Enrollment Operations Manager |
| 5.1 | Enrollment Operations Manager |
| 5.2 | Enrollment Operations Manager |
| 5.3 | Enrollment Operations Manager |
| 6.1 | Integration Lead, Meridian Enrollment Hub |
| 6.2 | Enrollment Operations Manager |
| 7.1 | Production Operations Lead |
| 7.2 | Information Security Officer |
| 7.3 | Compliance Officer |

## Rows in the workbook that are not in the BRD

| Sub-capability | Req ID | Requirement | Priority | Source |
|---|---|---|---|---|
| 1.2 | BR-051 | The system shall process a file whose header environment indicator is T in test mode: it shall validate and acknowledge the file but never load it to PlanCore 6. | Must | Requirements workshop, 21 October 2026 |
| 2.1 | BR-052 | The system shall reject a file when the trailer control total does not equal the sum of the coverage effective dates on its detail records. | Must | Requirements workshop, 21 October 2026 |
| 6.1 | BR-053 | The acknowledgement file shall be sent to the clearinghouse within 30 minutes of the end of validation. | Should | Clearinghouse call, 28 October 2026 |
| 7.1 | BR-054 | The operations dashboard shall show the status of every file received in the last 30 days. | Could | Enrollment Operations review, 30 October 2026 |
