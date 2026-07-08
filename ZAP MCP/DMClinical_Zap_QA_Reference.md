# DMClinical Facebook Lead → CreateLead Zap — QA Reference

> Reference doc for QA-reviewing DMClinical clinical-trial recruitment zaps.
> Use this in a new Claude session (VS Code + Zapier MCP) to check any new zap against the known-good template.
> Last compiled: 2026-07-08

---

## 1. Standard Zap Structure

Every zap follows the same 4-step flow:

| Step | App | Action | Purpose |
|------|-----|--------|---------|
| 1 | Facebook Lead Ads (`FacebookLeadsCLIAPI@2.1.0`) | New Lead (`read`) | Trigger — pulls lead from a specific FB form |
| 2 | Formatter by Zapier (`ZapierFormatterCLIAPI@1.0.7`) | Format Phone Number (`number.phone_v2`) | Normalizes phone to E.164-without-plus (`format_string: 7`) |
| 3 | Formatter by Zapier (`ZapierFormatterCLIAPI@1.0.8`) | Extract Number (`string.number_extract`) | Strips zip code to digits only |
| 4 | Webhooks (`WebHookCLIAPI@1.0.29`) | Custom POST | Sends lead to DMClinical CreateLead API |

**Endpoint:** `POST https://api.dmclinical.com/leads/v1/createlead`

**Headers (constant across all zaps):**
- `apiKey: 9e79e322-0e68-4662-88c7-abd1bb96888c`
- `Ocp-Apim-Subscription-Key: 84f0847372b0436a81a0c1abc448f356`
- `Content-Type: application/json`

**Constant body fields:**
- `Lcampaignid: 326`
- `Lgender: null`

---

## 2. Webhook Body Template (Known-Good)

```json
{
    "Lcampaignid": 326,
    "Lcampaignreferraladname": "{{=gives['<TRIGGER_KEY>']['adset_name']}}|{{=gives['<TRIGGER_KEY>']['ad_name']}}",
    "Lcampaignreferralid": <UNIQUE_PER_ZAP>,
    "Ldateofbirth": "{{=gives['<TRIGGER_KEY>']['date_of_birth']}}",
    "Lemailaddress": "{{=gives['<TRIGGER_KEY>']['email']}}",
    "Lfirstname": "{{=gives['<TRIGGER_KEY>']['first_name']}}",
    "Llastname": "{{=gives['<TRIGGER_KEY>']['last_name']}}",
    "Lfullname": "{{=gives['<TRIGGER_KEY>']['first_name']}} {{=gives['<TRIGGER_KEY>']['last_name']}}",
    "Lgender": null,
    "Lmetropolitanareaid": "<METRO_CODE>",
    "Lphone": {{=gives['<PHONE_STEP_KEY>']['output']}},
    "Lzapname": "<EXACT ZAP TITLE>",
    "Lzipcode": "{{=gives['<ZIP_STEP_KEY>']['output']}}",
    "Lstateid": <STATE_ID>,
    "Lleaddatetime": "{{=gives['<TRIGGER_KEY>']['created_time']}}"
}
```

> **CRITICAL:** In the known-good baselines `Lphone` is **UNQUOTED** — it is sent as a JSON number, not a string. Newer zaps have started wrapping it in quotes; that is a template drift issue (see §5).

---

## 3. QA Checklist (run for every zap)

### Structure & references
- [ ] All 4 steps present, correct app + version for each
- [ ] Give keys: trigger key used in Steps 2, 3, and all trigger-derived body fields
- [ ] `Lphone` references the **phone step's** output key (Step 2)
- [ ] `Lzipcode` references the **zip step's** output key (Step 3)
- [ ] Verify each `gives['...']` key actually maps to the intended step's output (duplicated zaps can shift IDs)

### Step 1 — Trigger (highest-risk for copy-paste errors)
- [ ] `parammap.form` name matches the **zap title's city/study**
- [ ] `form` ID is **unique** to this zap — NOT reused from the zap it was cloned from
- [ ] `page` = `1447131882169245` (DM Clinical Research)
- [ ] Reminder: *updating a FB form assigns a new form ID — the form must be reselected from the dropdown*

### Step 4 — Body values
- [ ] `Lmetropolitanareaid` matches the city (see §4)
- [ ] `Lstateid` matches the city's state (see §4)
- [ ] `Lcampaignreferralid` is unique to this zap
- [ ] `Lzapname` matches the exact zap title
- [ ] `Lcampaignid` = 326
- [ ] `Lphone` is **unquoted**

### Flags
- [ ] `has_automatic_issues` is `false` on **every** node (especially Step 4). If `true` → open that step in the editor and resolve the warning before publishing.
- [ ] Pause states consistent — watch for Step 1 live while Steps 2–4 paused
- [ ] `authentication_id` is the intended FB credential (two are in use — see §4)

---

## 4. Reference Tables (built from reviewed zaps)

### Metro codes & State IDs
State names below are **inferred from the city**, NOT confirmed against a DMClinical lookup table. Confirm against their official reference if in doubt.

| City | Metro (`Lmetropolitanareaid`) | `Lstateid` | Inferred State |
|------|------|----------|--------|
| Phoenix | PHX | 3 | Arizona |
| Bradenton | SRQ | 9 | Florida |
| Miami | MFL | 9 | Florida |
| Houston | HOU | 43 | Texas |
| Indianapolis / Indy | IND | 14 | Indiana |
| Seattle | SEA | 47 | Washington |
| Philadelphia | PHL | 38 | Pennsylvania |
| Detroit | DET | 22 | Michigan (unverified — no prior Detroit zap to cross-check) |

### Facebook authentication IDs
| Auth ID (truncated) | Used by |
|------|---------|
| `e95d3adcadbc...` | Original batch (RSV, all May Houston zaps, Indy Heart Failure, Miami) |
| `5b190324d93c...` | Newer "Meta - ALV" batch (Seattle onward) |

> Two FB credentials are in circulation. Confirm the newer `5b19...` credential has access to the correct FB page/forms before relying on it.

### Give-key patterns (all valid)
Zapier assigns these; they are **not** always strictly sequential. All of the following have been confirmed working:
- Strictly sequential: trigger → +1 → +2
- Gap of 2 (skips one): e.g. `...923 → ...924 → ...926`
- Larger gaps also occur (Detroit: `...382 → ...386 → ...388`)

The pattern itself is not a defect. What matters is that each key in the body **actually points to the right step's output** — verify in the editor if a gap looks unusual.

### Campaign referral IDs seen (must be unique per zap)
1703, 1704, 1705, 1706, 1707 (May Houston batch); 1711 (Bradenton), 1712 (Phoenix RSV); 1718 (Indy HF), 1720 (Miami HF); 1797 (Seattle), 1801 (Houston T2D), 1802 (Indianapolis COPD), 1803 (Philadelphia COPD), 1804 (Phoenix COPD), 1806 (Detroit).

---

## 5. Known Recurring Issues (watch for these)

| # | Issue | Severity | Detail |
|---|-------|----------|--------|
| 1 | **Wrong form connected** | 🔴 Critical | Cloned zap keeps the source city's `form` ID and `parammap` form name. Cross-wires two cities' lead capture. Fix: reselect the correct form in Step 1. (Seen: Indianapolis COPD initially carried Phoenix's form ID `1323450383301010`.) |
| 2 | **`Lphone` quoted** | 🟡 Medium | Newer ALV zaps wrap `Lphone` in quotes, sending it as a string instead of a number. Baselines send it unquoted. Fix at the template source so new clones stop inheriting it. |
| 3 | **`has_automatic_issues: true`** | 🔴 High | Zapier's own editor flag. Seen on Philadelphia COPD Step 4. Always investigate in the editor before publishing. |
| 4 | **Different FB auth ID** | 🟡 Low | Newer zaps use `5b19...` instead of `e95d...`. Likely intentional (ALV campaigns) but confirm page/form access. |
| 5 | **Inconsistent pause states** | 🟡 Low | Step 1 `paused:false` while Steps 2–4 `paused:true` in export — means the zap was off/draft at export time. Turn on via the top-left toggle, then Publish (drafts don't go live until published). |
| 6 | **Leading-zero zip risk** | 🟢 Info | `number_extract` strips leading zeros. Not an issue for current AZ/FL/TX/etc. markets, but watch if a Northeast market (zips starting 0) is added. |

---

## 6. Editor / UI Notes

- **On/off toggle:** top-left of the Zap editor (blue pill next to Search). Blue = on, grey = off.
- **Draft vs published:** a zap can show "Draft" in the top bar. Changes are NOT live until the purple **Publish** button (top-right) is clicked. The previously published version stays active until then.
- **Form reselect reminder** (shown by Zapier on Step 1): *"When you update a form, Facebook assigns a new form ID. You must reselect it from the dropdown menu."*

---

## 7. Quick "Is this zap safe to publish?" summary

Publish only when ALL are true:
1. Step 1 form ID + form name match the zap's own city (not a clone source)
2. Metro code and state ID match the city
3. `Lcampaignreferralid` and `Lzapname` are unique/correct for this zap
4. `has_automatic_issues: false` on every node
5. `Lphone` unquoted (or accepted as a known, tolerated deviation)
6. Correct FB auth credential
