# Owner feedback sessions

The owner tests the app by talking to it **about the app itself**: what he sees, what's missing, what he pictures. Those sessions are both a real-use test (transcription, routing, compile quality on real rambling speech) and a product spec in his own words. Owner's idea, 2026-12-09: "that can also be used for a different purpose, which is to actually specify what the current issues of the app are."

## How it works
- In the app he talks into the project **"AI companion"** (any project whose name contains "AI companion" counts).
- `node scripts/export-feedback.js` (or `npm run export-feedback`) copies that project's documents and **every message of the sessions that touched it** (verbatim, with the app's reply when the conversation log still has it) to `docs/owner-feedback/<project id>/` (`documents/`, `sessions/<date>.md`). Other projects are never exported.
- **Every coding-agent session starts by running it** (AGENTS.md), reading anything new, committing the export and writing a short review below: what he asked for, what the app got wrong, and what goes into the next goals.

## How to weigh it (owner's own words, 2026-12-09)
He warned that an AI agent may take "a small, tiny thing which really isn't important" and spend "10 hours on some tiny feature". So:
- Weigh by how much he dwells on something and whether he calls it important, not by whether it was mentioned.
- Things he calls brainstorming are options, not decisions.
- When unsure whether something is a request, list it under "Open" here and ask him (docs/QUESTIONS.md), don't build it.

## Reviews

### Session 2026-12-09 (first real use; 5 messages, ~10 min, English, home desktop)
**What he said matters most, in his order:**
1. **No bugs, and larger consistent documents.** "The bigger concern about this project is its ability to actually create larger, consistent documents and that there are no bugs." He repeated "the important thing is that these things work."
2. **The balance between keeping content, removing rambling, and structure** ("the biggest challenge as I see it"). Remove the least important rambling (his example: 300 words said, 200 written, nothing lost), but **when unsure, keep it**: "there is a legitimate risk that the AI agent tries to summarize and then it just leaves out important stuff." Structure matters more because sessions will be long, with many messages.
3. **Model choice (brainstorming, his word):** light models will struggle as projects grow; heavy models get expensive on big projects; "medium models might be a good middle ground." Small test projects flatter light models, so tests must include large projects.
4. **These sessions as a channel** (this folder): talk to the app about the app, both to test transcription and to describe missing features.

**What the app did (measured):**
- Transcription: very good by his own account, including the names Gul'dan, Genji and Jinzo.
- Routing: messages 1–2 (mic test, names) were answered as chat and not saved; messages 3–5 went to a new project "AI companion" (name correct), document "Test notes". He wanted, and got, one document; he mentioned two would also be worth testing.
- **Retention: 790 of the ~1330 words he said about the app were kept (0.59); his 821-word message became +463 words (0.56).** Our eval fixtures land at 0.79–0.89. Reading it side by side, every point he made is there (the 10-hour warning, 300→200 words, the three-way balance, light/medium/heavy models), so this is condensing, not loss. He noticed it ("not as long as I had expected") and accepted it ("not necessarily a bad thing"), but he leans toward keeping more.

**Problems found:**
- **Fixed now:** he read the document's title ("Test notes") as the project's name, because the side panel showed only the document. The panel now says "Project: AI companion" above the document, and a reply that creates a project says "New project: …" in its meta line.
- **Open:** his instruction to the app, "create a project called AI companion", was written into the document as content ("Create a project called AI companion, the placeholder name for this project."). Instructions to the app should be carried out, not recorded. Needs a COMPILE/router prompt change plus an eval fixture.
- **Open:** "an EC or like a light model" was kept as `[unsure: an EC or a light model]`. Marking it was right (probably a mis-transcribed "an easy"), but it's an example of where the `[unsure]` marker shows up in practice.

**For the next sessions (in this order):**
1. Turn this session into an **eval fixture** (`eval-compile`): his 821-word message with must-keep facts, `minRatio` around 0.6, plus a check that no instruction-to-the-app text lands in the document. It's real rambling speech, the kind our synthetic fixtures don't cover.
2. **Lean the compile toward keeping more when unsure** (his stated preference), without bringing back the duplication fixed on 2026-12-09. Measure with this fixture and the existing ones before and after.
3. **Large-project testing:** he expects light models to degrade as projects grow. Add an eval that compiles into a big (15–30k character) multi-document project, and only then reopen Q7 (light/medium/heavy model) with numbers.
4. Fix "instructions to the app written as content" (above).
