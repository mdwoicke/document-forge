# VCDP Eligibility Feed Modernization: Delivery Kickoff Notes

Synthetic test document. Not real programme data.

**Date:** 16 November 2026, 10:00 to 11:30 Eastern Time (video call)
**Facilitator:** Jordan Pike, Senior Business Analyst
**Note taker:** Marisol Venn, QA Lead

**Attendees, Cedar Ridge:** Owen Marchetti (Program Director, VCDP Operations), Lucia Brandt (Enrollment Operations Manager), Samir Okonjo (DENTRAC Platform Owner), Keiko Danvers (Integration Architect), Victor Amsel (Claims Operations Manager), Graham Whitlow (Information Security Officer, first 30 minutes only)

**Attendees, NVCA:** Renata Folau (Enrollment Data Lead), Desmond Hallward (Identity Management Lead), Calvin Oyelaran (VEES Support Lead)

**Apologies:** Theresa Calloway

## Purpose

Walk through BRD version 1.0, agree how the delivery team will work with NVCA, and close as many of the BRD open questions as possible.

## Discussion

### Holiday processing (BRD open question 1)

Renata confirmed UEP does not produce a daily change file on the eleven federal holidays NVCA observes, but UEP will still release a file on a holiday if it was held over from the previous business day. Owen and Lucia agreed: a file that arrives on a federal holiday is registered and acknowledged at file level as normal, but loaded to DENTRAC with the next business day's files. The missing-file alert must not fire on a federal holiday. Jordan to add this as a requirement.

### Crosswalk exceptions (BRD open question 2)

Desmond said NVCA Identity Management will own the resolution of crosswalk exceptions, because only NVCA can merge or split identities. Cedar Ridge Enrollment Operations will raise each exception to NVCA through the shared exceptions mailbox the same day. NVCA will work to the timing already in BR-017 (resolved before the next daily file is processed) and will tell Lucia by 15:00 when an exception cannot be closed in time. Lucia asked that open exceptions stay visible on the daily reconciliation report until they are closed.

### Parallel run

Samir and Marisol said 30 days is too short to see a monthly full audit file reconciled against DENTRAC more than once. Owen agreed with NVCA that the parallel run will cover two full monthly cycles: 60 calendar days, from 1 February to 1 April 2027, so that the February and March audit files are both compared. VEES will keep producing the nightly extract until the switch-off decision. Calvin confirmed VEES can run to the end of June 2027 but not later.

### Retroactive window

Owen asked why the BRD says 12 months in one place and 180 days in another. Renata said UEP will only send retroactive changes up to 180 days; anything older goes through the manual correction process. Not closed in the meeting: Victor wants to check the impact on recoveries before agreeing. Jordan to follow up.

### Format

Renata said NVCA will send pipe-delimited text during the parallel run. JSON may follow later in 2027 but there is no date. BRD open question 4 stays open until NVCA confirms whether JSON will be needed at all.

### Dependant age-out

Not discussed; Renata to bring the policy reference to the next session.

## Decisions

1. Files arriving on a federal holiday are loaded with the next business day's files; no missing-file alert on federal holidays.
2. NVCA Identity Management owns crosswalk exception resolution; Cedar Ridge Enrollment Operations raises each exception the same day.
3. Parallel run is 60 calendar days covering two monthly full audit files.

## Actions

| No. | Action | Owner | Due |
|---|---|---|---|
| 1 | Add the holiday rule and update BR-017 and BR-039 in BRD version 2.0. | Jordan Pike | 4 December 2026 |
| 2 | Send the list of federal holidays NVCA observes for 2027. | Renata Folau | 23 November 2026 |
| 3 | Confirm the retroactive window impact on recoveries. | Victor Amsel | 30 November 2026 |
| 4 | Provide the facility code to care region table. | Renata Folau | 30 November 2026 |
| 5 | Provide the dependant age-out policy reference. | Renata Folau | Next session |
| 6 | Set up the shared exceptions mailbox. | Lucia Brandt | 27 November 2026 |
