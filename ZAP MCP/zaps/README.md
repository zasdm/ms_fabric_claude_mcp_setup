# Zap JSON exports (QA intake)

Drop each Zap's exported JSON here, named exactly after the Zap:

```
ZAP MCP/zaps/<ExactZapName>.json
```

Example: `Phoenix COPD.json`

When you ask me to "QA the zaps in ticket N", I match the Zap names listed in that
ADO ticket to files in this folder and review each one against
`../DMClinical_Zap_QA_Reference.md`.

To export a Zap's JSON: open the Zap in Zapier → **•••** menu → *Copy / Export*.

If a Zap named in the ticket has no matching file here (and no JSON pasted in the
ticket or chat), it's reported as `NOT REVIEWED — no JSON provided` rather than guessed.

See `../Zap_QA_Framework.md` for the full loop.
