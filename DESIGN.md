# Shahkelid design

Chat is the work surface. The rail lists the Agency Director first, then this business's Report, Automations and Connections, then its channels, then the agency behind them. Everything stays visible on a wide screen and moves under More on a phone. Approvals happen in chat. A department page presents its records and offers one clear way to ask for the next job in chat.

Show one status derived from saved work and its approval. Let the owner review evidence and explicit approvals inside the conversation. Show supporting briefs, agent progress and manual controls on demand. Keep new ads paused through the operator flow.

Every colour is a token in `web/src/theme.css`, in a light and a dark step. Surfaces are cool paper and white, text is navy ink, and the main button on a screen is ink. Violet marks what is selected, linked or running. Yellow is a status colour, kept for what needs the owner, and never part of the brand. The brand is navy, blue and white (`--brand`): a crown with a key cut from its centre. Logo files are in `brand/`. Green and red always come with words or an arrow. A team colour stays on its mark and its charts and never fills a page.

A business report opens with one sentence that says how the period went, then the figures it rests on. Channels keep the same chart colour everywhere (`--c-*`), checked for colour-blind readers. Charts have one axis, readable values on hover and arrow keys, and a table. Colour a change only from five percent. Write a dash for a missing figure, never a zero. Hide a section that has nothing to show, and give a new business its next step instead.

Use the existing type scale. Keep status in words and let layout wrap at mobile widths. Place visible focus on the active control and use natural direction for project names, chat and marketing copy.

During review, apply the delivery filter from [anti-slop](https://github.com/miqdadbadjuber/anti-slop). Remove repeated status and copy, check that each visible action has a purpose, and verify the corresponding server state and the narrow layout.
