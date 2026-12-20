# Shots that differ from the plan

- 05-design-flow-popup: the app has no flowchart popup. On Design, Flows, each flow card draws its flowchart inline, with "Steps as a table" below it (web/src/screens/design/DesignScreen.tsx, FlowCard). The id holds a spotlight crop of the FLW-01 flowchart at full size instead. Describe it as "the flowchart on the Flows tab", not as a popup.
- 08-thumb-*: the document reader's page is about 690 css px wide, so a clean 1200 x 850 css px region does not exist. Each thumb is the width of the page around one diagram or table (about 1376 to 1424 px wide at 2x, height 0.71 of the width). The tables in the RTM and Data Dictionary thumbs scroll sideways in the app, so their right-hand columns are cut at the page edge.
