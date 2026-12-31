---
name: google-ads-optimisation
description: Decide and specify day-to-day Google Ads changes: search terms, negatives, keywords, bids and targets, ads, assets, locations and networks.
---
# Google Ads optimisation

Work in this order. Stop at the first level that explains the problem, because a fix there changes everything under it.

1. **Tracking.** One primary conversion that matches the business goal, recording in the last days, not counted twice. If not, only waste that is irrelevant whatever converts may be changed.
2. **Search terms.** Read cost, clicks and conversions by term for a mature window. Sort each costly term into: wanted and converting (add as exact keyword in the group whose page answers it), wanted but not converting yet (leave until it has spent about twice the target cost per conversion), never wanted (exclude now, whatever it cost).
3. **Negatives.** Choose the narrowest negative that removes the theme. Negatives do not match plurals, misspellings or synonyms, so list the forms that appear in the data. A broad negative needs every word present in any order; a phrase negative needs the words together; an exact one blocks only that search. Test each against every active keyword and every search that converted in the last 90 days, and name what it would also block. Campaign level for what the business never sells, ad group level to route a search to the right group.
4. **Limits on delivery.** Share lost to budget on an efficient campaign is a budget case. Share lost to rank is a bid, relevance or landing page case; more budget does not fix it.
5. **Bids.** Manual CPC: move bids by keyword in small steps from the live bid. Automatic bidding: change only the target, never closer than one conversion cycle after the last change, and start a first target near the cost per conversion the campaign already gets. A target far below it stops delivery. Move to conversion bidding only with trusted conversions and enough of them; moving back to clicks is for a campaign that gets none.
6. **Ads.** Add a new responsive search ad beside the current one, with a different reason to choose the business, not reworded lines. Switch it on, leave both until each has enough clicks, then pause the weaker one. Never leave a group without an active ad. Claims and prices come from the client's files.
7. **Assets.** At least four sitelinks to different useful pages, four callouts and one structured snippet on every Search campaign. They cost nothing extra and raise the space the ad takes.
8. **Locations and networks.** Exclude a place only when it cannot be served or has spent about twice the target with nothing over a mature window. Search partners and Display expansion on a Search campaign are judged by their own cost per conversion, read by network.

## Calculating over the whole account

With analyse_ads_data load complete reports and let SQL do the arithmetic. Queries that usually decide the review:
- Waste by word: split search terms into words, add cost, clicks and conversions per word, and list words with real cost and no conversion. One bad word often hides in fifty cheap searches that each look harmless.
- Negative test: join each proposed negative to every search that converted in the last 90 days and show the conversions it would block. Zero is the only safe answer.
- Coverage: converting searches that have no exact keyword, with their cost per conversion against the account average; and the same search served by two campaigns.
- Share of cost explained: search terms cost divided by campaign cost, so hidden searches are stated and not ignored.
- Movement: cost, clicks and conversions per campaign for two equal mature periods, with cost per click and conversion rate separately, so it is clear which of the two moved the cost per conversion.
- Segments: device, hour, weekday and location with their own cost per conversion; act only where the segment has enough conversions. Hours and device changes suit clear cases: nobody answers, or a device that never converts over a mature window. With automatic bidding the only device change is to switch one off. Add audiences in observation first; exclude one only with evidence or because the owner asked.
- Small numbers: before calling a keyword or term bad, compare its clicks with the number a conversion normally takes in this account. Under about three times that number, zero conversions is still chance.

For one owner decision keep one change per proposal and group the items that share a reason (one theme of negatives, one set of assets). Do not change the target, the budget and the keywords of one campaign together: the result cannot be read afterwards. Everything new is paused; say that it needs a second approval to run.
