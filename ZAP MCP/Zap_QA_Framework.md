# Zap QA Framework — DMClinical (ADO-driven)

> How new DMClinical recruitment Zaps get QA'd from an Azure DevOps ticket, end to end.
> Companion to [DMClinical_Zap_QA_Reference.md](./DMClinical_Zap_QA_Reference.md) (the known-good pattern + checklist).
> Runs in a VS Code + Zapier MCP session. Last updated: 2026-07-08.

---

## 0. What this is (and isn't)

- **QA method = static review.** We do **not** trigger or "run" the live Zap (Zapier MCP has no run-a-saved-Zap button). We inspect the Zap's **exported JSON** and confirm it matches the pattern of known-good Zaps in the reference doc.
- **Input = an ADO ticket** listing the Zap name(s) under test.
- **Output = a QA comment** posted to that ADO ticket's discussion (pass / fail per Zap + findings). The ticket description and state are left untouched.

---

## 1. The loop

```
You                                   Me (Claude + Zapier MCP)
───                                   ────────────────────────
1. Create an ADO ticket
2. List the Zap name(s) in it
3. Communicate each Zap's JSON  ─────►
   (see §3 for how)
4. Say "QA the zaps in ticket N" ────► 5. Read ticket N  (Azure DevOps: Find Work Item)
                                       6. Pull the Zap name list + locate each JSON
                                       7. Run the §4 checklist against each Zap
                                       8. Post a QA comment on ticket N
                                          (Azure DevOps: Update Work Item → System.History)
◄──────────────────────────────────── 9. Summarize verdicts back in chat
```

---

## 2. How to write the ADO ticket (intake convention)

Chosen mode: **names + I infer** — you don't have to fill a rigid template. Minimum viable ticket:

- **Title:** anything, e.g. `Zap QA — COPD batch 2026-07`
- **Body / description:** one Zap name per line. A bullet or numbered list is ideal, e.g.
  ```
  Zaps to QA:
  - Phoenix COPD
  - Detroit COPD
  - Philadelphia COPD
  ```
- Naming should match the **exact Zap title** (that's also what `Lzapname` must equal).

Default project when you don't say otherwise: **Data Analytics Platform**. If the QA ticket lives elsewhere (e.g. *Recruitment Management*), just name the project when you kick it off: *"QA the zaps in Recruitment Management ticket 20512."*

---

## 3. How to communicate each Zap's JSON

I need the Zap's exported JSON to review it. Provide it any one of these ways (checked in this order):

1. **File drop (preferred):** save the export as `ZAP MCP/zaps/<ExactZapName>.json`. I match it to the ticket's Zap names by filename.
2. **Paste into the ticket:** put the JSON in the ticket description or a comment, under a heading with the Zap name.
3. **Paste into chat:** drop it in the conversation when you ask me to run QA.

> To export a Zap's JSON in Zapier: open the Zap → **•••** menu → *Copy / Export*. If a name has no JSON in any of the three places, I flag it as `NOT REVIEWED — no JSON provided` rather than guessing.

---

## 4. QA procedure (per Zap)

Run the full checklist from [DMClinical_Zap_QA_Reference.md](./DMClinical_Zap_QA_Reference.md) §3, plus the reference tables in §4 and the recurring issues in §5. Condensed pass gate:

**🔴 Blockers (any one → FAIL):**
1. Wrong / cloned `form` ID or `parammap.form` name — doesn't match the Zap's own city/study (Ref §5 #1)
2. `has_automatic_issues: true` on any node (Ref §5 #3)
3. `Lmetropolitanareaid` or `Lstateid` wrong for the city (Ref §4)
4. `Lcampaignreferralid` not unique / reused from clone source (Ref §4)
5. `Lzapname` ≠ exact Zap title
6. `page` ≠ `1447131882169245`
7. A body `gives['...']` key points at the wrong step's output (Ref §3)

**🟡 Warnings (PASS WITH NOTES):**
- `Lphone` quoted instead of unquoted number (Ref §5 #2)
- Newer FB auth `5b19...` in use — confirm page/form access (Ref §5 #4)
- Inconsistent pause states / exported as draft (Ref §5 #5)
- Northeast (leading-zero) zip market — `number_extract` strips the zero (Ref §5 #6)

**✅ PASS** = all 4 steps present with correct app+version, no blockers, warnings (if any) explicitly listed.

Every finding must cite the exact JSON field/step so it's actionable in the editor.

---

## 5. QA comment format (posted to the ticket)

Posted via **Azure DevOps: Update Work Item**, field `System.History` (adds to the discussion; nothing else is modified). Template:

```
🧪 Zap QA — <date> (automated static review vs known-good template)

<ZapName1> — ✅ PASS
  • (notes, if any)
<ZapName2> — ❌ FAIL
  • 🔴 <blocker>: <field/step> — <what's wrong> → <fix>
<ZapName3> — ⚠️ PASS WITH NOTES
  • 🟡 <warning>: <detail>
<ZapName4> — ⏭️ NOT REVIEWED — no JSON provided

Summary: X pass · Y fail · Z with notes · W not reviewed
Reference: DMClinical_Zap_QA_Reference.md (compiled 2026-07-08)
```

Optional (only if you ask): set `System.Reason` = `Review/Test Passed` / `Review/Test Failed`, or move `System.State`. Off by default.

---

## 6. Locked Azure DevOps values

| Thing | Value |
|-------|-------|
| Default project | `Data Analytics Platform` |
| Default team | `Data Analytics Platform Team` (`fefbec56-b318-4f7c-a96d-f693144fe6d4`) |
| Read a ticket | Find Work Item · `id_or_query: "Query in Zap"` · WIQL `SELECT [System.Id],[System.Title],[System.Description],[System.State] FROM WorkItems WHERE [System.Id] = <ID>` |
| Post the comment | Update Work Item · `work_item: <ID>` · `work_item_type: <type>` · `System.History: <comment>` |

If Find Work Item's projection doesn't surface `System.Description`, fall back to the raw GET (`azure_devops_make_api_get_request`) on the work item, or ask for the Zap names directly.

---

## 7. Saved skill

This framework is saved as the Zapier MCP skill **`zap qa`**. Invoke it with:

> "QA the zaps in ticket 20512" (add a project name if not Data Analytics Platform)

The skill re-reads this file and the reference doc each run, so updating either doc updates the QA behavior.
