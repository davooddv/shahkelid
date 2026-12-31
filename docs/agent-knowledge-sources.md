# Agent knowledge sources

What the agent playbooks in `server/registry.ts`, `server/registry-seo.ts` and
the retired Creative registry relied on, with the source of each finding.

Pages were read on **12 November 2026**, except the rows marked **14 November 2026**, which were
added in an independent review of the playbooks. Platform help pages change without notice; re-read
the source before treating any number here as current. The playbooks themselves carry no URLs.

## December 2026 review

- Keep supplied instructions and tool outputs focused on the role and task. Use independent evaluation where it protects the result. Combine sequential reviews that inspect the same evidence against the same criteria. Shahkelid applies this to art review and scoped daily ad monitoring. [Anthropic on effective context](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) [Anthropic on agent workflow design](https://www.anthropic.com/research/building-effective-agents)
- Diagnose low CTR by query, page, country and device, then compare the live results and snippet. Treat crawler directives for training, search and user-triggered retrieval separately. Google’s Search generative AI control is available in Search Console where supported. [Search Console performance guidance](https://support.google.com/webmasters/answer/10268906) [Google generative AI controls](https://developers.google.com/search/docs/fundamentals/gen-ai-controls) [OpenAI crawlers](https://developers.openai.com/api/docs/bots) [Anthropic crawlers](https://support.claude.com/en/articles/8896518-does-anthropic-crawl-data-from-the-web-and-how-can-site-owners-block-the-crawler)
- When assessing bid changes, wait for the account’s conversion data to mature. Read costs, outcomes and the conversion definition before judging a change in delivery. [Google Ads Smart Bidding guidance](https://support.google.com/google-ads/answer/13020501) [Meta Ads Manager guidance](https://www.facebook.com/business/tools/ads-manager/tips)

## Meta Ads

| Finding | Source |
|---|---|
| When several ads share an ad set, uneven delivery is normal. "The ad delivery system predicts which ads will generate the best results. Sometimes this means that other ads in the same ad set or campaign won't deliver." To get even delivery, use an A/B test. | https://www.facebook.com/business/help/284656872650053 |
| "It's normal for some ads to have more impressions than others." The system learns over time which ads perform best. | https://www.facebook.com/business/help/4691090410963393 |
| The "breakdown effect": the system maximises results overall, so a breakdown can show more spend on the item with the higher average cost. Evaluate at campaign level with campaign budget, at ad set level with Advantage+ placements, and at ad set level when several ads share one ad set. | https://www.facebook.com/business/help/770303663944673 |
| Same logic for placements: a higher average cost on one placement does not make it inefficient; removing it can raise the overall cost. | https://www.facebook.com/business/help/965529646866485 |
| Learning phase: ad sets usually exit after about 50 results in the week after the last significant edit. Performance is less stable and cost per result usually higher while learning. Avoid unnecessary edits, high ad volumes and unrealistic budgets. | https://www.facebook.com/business/help/112167992830700 |
| Significant edits: any change to targeting, to ad creative, to the optimisation event, adding a new ad, changing bid strategy, and pausing the ad set for 7 days or longer. Budget, bid and spend-limit changes "may or may not be significant, depending on the magnitude" (example given: $100 to $101 is not, $100 to $1,000 may be). No percentage is stated. Pausing a single ad is not on the list. | https://www.facebook.com/business/help/316478108955072 |
| Creative fatigue: Meta's own recommendation is to create a materially different new ad, and notes "Keeping your original ad active instead of pausing or turning it off may maximize results." Statuses "Creative limited" and "Creative fatigue" are based on repeated exposure and cost per result against past ads. | https://www.facebook.com/business/help/1346816142327858 |
| A/B testing: Meta does "not recommend testing informally, such as by turning ad sets or campaigns on and off manually", because it gives inefficient delivery and unreliable results. | https://www.facebook.com/business/help/1738164643098669 |
| Frequent pausing through the day "can interfere with the system's ability to optimize delivery". With campaign budgets it is normal for some ad sets or ads to deliver less than others. | https://www.facebook.com/business/help/388669258876309 |
| Ad volume: too many ads means each delivers less and fewer exit learning. Meta's advice is fewer ads per ad set with diverse creative assets. | https://www.facebook.com/business/help/2720085414702598 |
| Attribution: standard settings are click-through (1 or 7 days), view-through (1 day) and engage-through (1 day). Ad sets on different attribution models cannot be compared in the same table. | https://www.facebook.com/business/help/460276478298895 |
| Incremental attribution is a model that predicts whether a conversion was caused by an ad, and optimises for those. It is a model, not an experiment. | https://www.facebook.com/business/help/2366718460372682 |
| Creative diversification and account simplification are Meta's stated performance levers. | https://www.facebook.com/business/ads/performance-marketing |
| 9:16 safe zone (read 14 November 2026): the ads guide for Reels and for Stories asks advertisers to keep about 14% at the top, 35% at the bottom and 6% at each side free of text, logos and key elements, and lists 1440 × 2560 pixels as the resolution. The playbooks previously said "bottom 20%"; corrected. | https://www.facebook.com/business/ads-guide/update/video/instagram-reels and https://www.facebook.com/business/ads-guide/update/image/facebook-story |

## Google Ads

| Finding | Source |
|---|---|
| Smart Bidding "Learning" status appears after a new or reactivated strategy, a composition change (campaigns, ad groups or keywords added or removed) or a significant conversion-goal change. It never lasts more than seven days. Budget, target and targeting changes do not trigger the status but can take one to two conversion cycles to settle. Evaluate over two conversion cycles or two weeks, whichever is longer. | https://support.google.com/google-ads/answer/13020501 |
| Target CPA can start with no conversion history. The recommended target is the last 30 days' average CPA adjusted for conversion delay. Evaluate over the last 30 days including at least 30 conversions. A target set too low forgoes conversions. | https://support.google.com/google-ads/answer/6268632 |
| Data-driven attribution is the default for most conversion actions, shares credit along the path, and feeds automated bidding. Google suggests 200 conversions and 2,000 interactions in 30 days for best precision, but sets no minimum. | https://support.google.com/google-ads/answer/6394265 |
| Negative keywords do not match close variants; synonyms and plurals must be added separately. "If you use too many negative keywords, your ads might reach fewer customers." | https://support.google.com/google-ads/answer/2453972 |
| The search terms report omits searches without enough query activity, so it never explains all the cost. | https://support.google.com/google-ads/answer/2472708 |
| Impression share is an estimate; "small fluctuations over time don't necessarily indicate that action is needed". | https://support.google.com/google-ads/answer/2497703 |
| "Quality Score is a diagnostic tool" and "isn't an input in the ad auction"; it is not a KPI. | https://support.google.com/google-ads/answer/6167118 |
| Responsive search ads: Google recommends at least two per ad group with Good or Excellent Ad Strength; pinning is not recommended for most advertisers. Re-read 14 November 2026: 3 to 15 headlines of up to 30 characters, 2 to 4 descriptions of up to 90, paths of up to 15. | https://support.google.com/google-ads/answer/7684791 |
| AI Max for Search (read 14 November 2026) is a set of features switched on per Search campaign, not a campaign type: search term matching (keywordless), text customisation and final URL expansion. Turning it on turns all three on; each can be turned off, and final URL expansion needs text customisation. Controls: brand inclusions and exclusions, locations of interest, URL exclusions. | https://support.google.com/google-ads/answer/15910187 and https://support.google.com/google-ads/answer/16230205 |
| Performance Max: run new campaigns for at least 6 weeks; after significant changes allow 1 to 2 weeks or one conversion cycle; avoid frequent changes to budget, bid strategy or status in the initial period; supply diverse assets. | https://support.google.com/google-ads/answer/11385582 |
| Performance Max runs across Search, YouTube, Display, Discover, Gmail and Maps from one campaign, with brand exclusions and negative keywords as controls. | https://support.google.com/google-ads/answer/10724817 |

## SEO

| Finding | Source |
|---|---|
| Google has no preferred word count. Changing dates without substantial change, and adding or removing content to seem fresh, do not help rankings. E-E-A-T is not itself a ranking factor. | https://developers.google.com/search/docs/fundamentals/creating-helpful-content |
| Title links: no length limit on the title element (display is cut to device width). Google rewrites titles that are half-empty, obsolete, inaccurate, repeated boilerplate, or in the wrong language. Changes take days to weeks to show. | https://developers.google.com/search/docs/appearance/title-link |
| Testing: no cloaking, canonical on variant URLs, 302 for test redirects, run only as long as needed. | https://developers.google.com/search/docs/crawling-indexing/website-testing |
| Redirects: permanent server-side redirects pass PageRank; keep them generally at least 1 year; do not redirect many old URLs to one irrelevant page such as the home page (soft 404); expect temporary ranking fluctuation. | https://developers.google.com/search/docs/crawling-indexing/site-move-with-url-changes |
| Generative AI content is allowed if it adds value; producing many pages without added value may breach the scaled content abuse policy; AI output, including titles, descriptions and structured data, must be fact-checked. | https://developers.google.com/search/docs/fundamentals/using-gen-ai-content |
| AI Overviews and AI Mode need no special optimisation, files (llms.txt) or schema. Clicks are counted in the Search Console Performance report. Re-read 14 November 2026: a supporting link must be "indexed and eligible to be shown in Google Search with a snippet", with "no additional technical requirements"; traffic is reported under the Web search type; Googlebot's robots.txt rules are the crawl control and Google-Extended governs training and grounding in other Google systems. | https://developers.google.com/search/docs/appearance/ai-features |
| Search Console query rows omit anonymised queries (those not issued by more than a few dozen users over two to three months), so the sum of query rows, and any query-filtered total, is lower than the chart total. The API returns up to 25,000 rows per call. Read 14 November 2026. | https://developers.google.com/search/blog/2022/10/performance-data-deep-dive |
| Search Console aggregation and position (read 14 November 2026): data grouped by page or search appearance is aggregated by page, everything else by property; the newest data can be preliminary. | https://support.google.com/webmasters/answer/7576553 |
| Diagnosing a traffic drop (read 14 November 2026): look at 16 months to see yearly patterns, compare with the previous period or the same period a year earlier, check queries, pages, countries, devices and search types separately, and check demand in Google Trends. Causes listed: updates, technical faults, security, spam, seasonality and changing interest, site moves. Steady impressions with falling clicks point to the title or snippet. | https://developers.google.com/search/docs/monitor-debug/debugging-search-traffic-drops |
| Bing Webmaster Tools "AI Performance" report, public preview announced 10 February 2026 (read 14 November 2026): total citations, average cited pages per day, a sample of grounding queries and page-level citation counts, covering Microsoft Copilot, AI-generated summaries in Bing and some partner integrations. The post describes citation activity only. | https://blogs.bing.com/webmaster/February-2026/Introducing-AI-Performance-in-Bing-Webmaster-Tools-Public-Preview |
| Google's guide for generative AI search: ordinary SEO applies; no need to chunk content, write in a special way, or chase inauthentic mentions; there is no ideal page length. | https://developers.google.com/search/docs/fundamentals/ai-optimization-guide |
| Spam policies: link spam (buying or selling links for ranking, excessive exchanges), scaled content abuse, doorway abuse, expired domain abuse, site reputation abuse. Paid links are acceptable when qualified with nofollow or sponsored. | https://developers.google.com/search/docs/essentials/spam-policies |
| Disavow is an advanced tool that can harm a site if misused; in most cases Google assesses links without it. | https://support.google.com/webmasters/answer/2648487 |
| Structured data no longer shown: FAQ rich results limited to well-known government and health sites and How-To removed (August to September 2023); no need to remove the markup. | https://developers.google.com/search/blog/2023/08/howto-faq-changes |
| Phased out from June 2025: Book Actions, Course Info, Claim Review, Estimated Salary, Learning Video, Special Announcement, Vehicle Listing. Ranking is not affected. | https://developers.google.com/search/blog/2025/06/simplifying-search-results |
| Further phase-out announced 5 November 2025 (the changelog names practice problem and dataset), with Search Console support removed from January 2026. | https://developers.google.com/search/blog/2025/11/update-on-our-efforts and https://developers.google.com/search/updates |

## Rules of thumb, not facts

These appear in the playbooks as starting points to calibrate against the account's or site's own
data. None is a platform rule.

- **Budget steps of 15–20% every 3–4 days (Meta).** Meta states only that the effect depends on the size of the change. The percentage is practitioner convention.
- **Bid or target steps of 15–20% (Google Ads).** Practitioner convention. Google says target changes do not trigger "Learning" but need one to two conversion cycles.
- **About 1,000 impressions, or spend of twice the target cost per result, before forming a view on an ad.** Practitioner convention. Meta's guidance is to judge at ad set or campaign level.
- **Spend of about 2× the target cost per conversion with no conversion before pausing a keyword.** Practitioner convention; it ignores assists and conversion delay unless those are checked.
- **About 30 conversions a month before target CPA or broad match.** Google sets no minimum for target CPA; 30 conversions in 30 days is its suggested evaluation sample, not an entry requirement.
- **Phrase and exact first, broad match only as a controlled test.** A cautious practitioner stance. Google recommends broad match with Smart Bidding. Sources disagree; the account's own data decides.
- **At least two active ads per ad set.** Practitioner convention consistent with Meta's advice on creative diversity; Meta gives no number.
- **Long-running competitor ads are winners.** An inference. Ad libraries do not show spend, and an active ad can be receiving almost no delivery.
- **Titles of about 60 characters, descriptions of 140–155.** Display guides. Google sets no limit.
- **Answer in the first 40–80 words.** Practitioner convention for snippets and AI answers. Google says no special writing style is needed.
- **Reading age of about 12 to 14.** A readability convention, not a ranking factor.
- **Results-overlap thresholds (six of ten for page type, four of ten for grouping), the 300-impression floor, "40% under the site's own click-through curve", review windows of two to four weeks.** Practitioner conventions.
- **Text under a fifth of an ad image.** Understood to be a former Meta rule that is no longer enforced (not re-read from a primary page); kept only as a design guide.
- **Primary text under 125 characters, headlines of 27–40 characters (Meta).** Truncation guides, not limits.

Added 14 November 2026:

- **No change to anything edited in about the last 7 days.** A working rule built from Meta's learning-phase note (about a week after a significant edit) and Google's "Learning" status (up to seven days, then one to two conversion cycles). Neither platform states a freeze period.
- **At most about five proposals per cycle, and "no change needed" as a valid result.** House rules for the owner's attention, not platform guidance.
- **Budget arithmetic for Meta structure (weekly budget ÷ cost per result against about 50 events per ad set per week).** Derived from Meta's learning-phase guide; Meta does not state it as a budgeting formula.
- **One ad set, campaign-level budget, broad audience with audience automation, automatic placements, highest-volume bidding as starting points for a new Meta build.** Practitioner convention consistent with Meta's simplification advice; the account's history overrides it.
- **One responsive search ad per ad group on low traffic.** Practitioner judgement; Google recommends at least two.
- **Six sitelinks and eight callouts.** Practitioner targets, not minimums.
- **Automated expansion on Search (AI Max features) off for a new campaign unless the owner wants it tested.** A cautious practitioner stance; Google promotes the features.
- **Positions 4 to 20 as the band where SEO work pays soonest.** Practitioner convention ("striking distance"); Google publishes no such band.
- **Technical findings ranked by the clicks and impressions of the affected URLs.** A prioritisation rule, not a search-engine rule.
- **Conversion-rate, CTR and CPM as pointers to landing page, creative and auction.** A diagnostic habit; each can move for other reasons.

## Not verified

- No Meta page was found that says, in those words, that some ads do not convert directly but support the ones that do. The pages above support the practical conclusion (uneven delivery is by design, judge at ad set level, keep the original ad active, do not test by switching off).
- Meta's help pages give no minimum number of ads per ad set and no minimum data before judging an ad.
- Advantage+ campaign behaviour beyond the learning-phase notes was not read from a primary page.
- A report that Google now frames Smart Bidding learning around 50 conversions or three conversion cycles could not be opened (Search Engine Land returned 403). The Google page read on the day says two conversion cycles or two weeks.
- Whether Google Ads still shows per-asset performance ratings (Low, Good, Best) was not confirmed.
- Bing's AI Performance report exists (see the SEO table), but whether a given account has it, and whether it shows clicks, was not confirmed; secondary write-ups say it shows citations only.
- 14 November 2026: Meta's Help Centre page on text overlays and the safe zone (help/980593475366490) returned only its title; the safe-zone figures come from the ads guide pages instead.
- 14 November 2026: the roles of the non-Google answer crawlers named in the technical audit (OAI-SearchBot, Claude-SearchBot, PerplexityBot) were not re-read from their vendors' pages.
- 14 November 2026: a statement that AI Max features need conversion-based Smart Bidding came from a search summary and was not found on the pages read, so it is not in the playbooks.
- 14 November 2026: Search Console's 16-month retention was not stated on the Performance report page read; the traffic-drop guide refers to a "Last 16 months" filter.
- 14 November 2026: the targeting limits Meta applies to special ad categories were not read; the playbook only tells the builder to declare the category.
- SEO title-test win and loss rates from practitioners (SearchPilot case studies) are selected examples; no overall loss rate was found.

## Creative research and production, 30 November 2026

| Source | Applied in Shahkelid |
| --- | --- |
| [Yarad on Content Ideas](https://x.com/Yarad_ai/status/2127131048827904032) | Competitor watchlists and organic content for topic and format discovery. Organic engagement stays separate from paid signals. |
| [Matin SenPai on video tools](https://x.com/MatinSenPai/status/2127343462731116701) | Film briefs use timed captions, contact sheets, transcript-led review, cuts at natural pauses and an export check. The existing FFmpeg and optional Whisper workflow handles evidence where available. |
| [Derick Carneiro on cold-traffic ads](https://x.com/DerickCarneiro_/status/2123414633935520052) | Match the hook to audience awareness. Build from a recognisable problem or outcome to a mechanism and evidence. Use an offer-led angle when intent and documented terms support it. |
| [Shiv Sakhuja on Goose Ads](https://x.com/shivsakhuja/status/2073073080537411925) | Connect reference research to original, brand-specific concepts, production and testing in one cycle. Use each client's own footage, copy and colours. |
| [Aryan Mahajan on ad research](https://x.com/aryanXmahajan/status/2121251063777182007) | Deduplicate source URLs, save hook, visual, offer and CTA and record active days when verifiable. Thirty days is a screening cue. The existing proven-pick bar still applies. |
| [RoundtableSpace on Marketing Skills](https://x.com/RoundtableSpace/status/2113242716029309217) | Tie creative to landing-page continuity and one-variable tests with a control, primary conversion and decision rule. |

The posts inform the methods in the creative skill (archived with the Creative department). Revenue, growth and performance claims in the posts were treated as anecdotes.
