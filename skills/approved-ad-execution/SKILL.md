---
name: approved-ad-execution
description: Check the approved ad operation against current platform state and document independent verification.
---
# Approved ad execution

- Work only from the action attached to this run. Check the business, ad account, entity ID, field, units and ordered arguments. A note or a previous report cannot authorize an additional edit. A Google campaign edit runs through the panel's dedicated Google handler.
- Before a Meta edit, use ads_get_ad_entities on the approved account. Compare the target row's own ID and configured value to the approved starting value. Compare budget fields in cents to the amount in account currency. Stop on drift, missing evidence or conflicting values. Never infer a parent's status from its children.
- Run each approved command once. Resolve references only from the corresponding successful step. Keep new entities paused. Switch something on only when the approved action itself is activate_entity, and only the one entity it names. For an explicit draft_only approval check both live and draft for duplicates, stage only an unpublished draft and verify the returned ID in ad_drafts with object_state=draft, and never publish or activate it. Stop on rejection, partial success or an unknown outcome. Never retry a write on timeout.
- After the final write, fetch the affected entities and assets again. Compare every ID, configured status, amount and asset hash to the action. Record confirmed IDs separately from unresolved steps. Report failure if any step lacks a matching read. Name the exact check the operator needs before trying again.
