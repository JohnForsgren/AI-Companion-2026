# Test notes

## Project

Create a project called AI companion, the placeholder name for this project.

At this point, no project is selected, as shown on the side of the screen. That makes sense because this has just been talk about the application itself. I don’t have a clear understanding of, or remember all the details from, my original specification, but I do remember that we are supposed to be dealing in projects here.

I’m now looking at a project called Test Notes, even though I said the project should be called AI Companion. That’s confusing, though not necessarily an issue. The fact that it hasn’t correctly named the project could be an issue, since misunderstandings like this could matter.

## Test session

- Inside a project, we could have multiple documents. [tentative]
- Since this is just a test session, we may only end up with a single document. [tentative]
- It could make sense to create two documents to test that experience. [tentative]

The application looks promising thus far: the transcriptions have worked very well. We will see how well the documents work. Once I have this basic test, the AI will be able to run some tests of its own to see if this is working.

There are two AI systems here: the AI agent creating these documents in these projects, and the AI that develops the application. When I say the AI will run tests of its own, I mean the AI that writes the application.

My bigger concern is the application’s ability to create larger, consistent documents and to have no bugs.

Talking to the AI to test the app can also serve another purpose: specifying the app’s current issues.

- A reasonable way forward for the coding agent designing the application could be to have sessions where I talk to the current AI companion, describe what I’m seeing with the project and perhaps describe missing features, while also testing the transcription. [tentative]

It is great to have a history, because it is useful to be able to go back and see what we have.

## Main concerns: content and structure

I want to be careful about how I describe things. In my experience, AI agents can get confused: I might mention something that is a tiny, unimportant thing in my head, but the agent assumes it is huge and spends 10 hours on a tiny feature. I’ll try, to the best of my ability, to describe the main topics.

My previous message felt like it contained a lot, but what appeared in the document on the side was shorter than I expected. That is not necessarily bad. I want a balance between making sure what I say is kept and avoiding having the AI agent retain every single detail.

For example, if I give 300 words and ramble a lot, technically it might take 300 words to pin down everything I said. But the same thing could be said in 200 words by removing some of the least important aspects and rambling, while still retaining the whole thing. Judging what is unimportant is a difficult balance. At this point, I lean towards keeping more: if there is uncertainty, I think it is more important to keep the text, because there is a legitimate risk that the agent summarizes and leaves out important things. In my view, this is the biggest challenge.

Structure is a third related concern that makes the task of summarizing everything more complex. The three things at play are keeping the actual content, removing the least important rambling so the text is not completely cluttered with nonsense in an attempt to keep every word, and maintaining some structure. Structure becomes especially relevant because these sessions are intended to be quite long, with multiple messages in a single chat.

The important thing is that these things work: I want to make sure there are no bugs in the game and that there is a good balance between these areas.

## Model capability and cost

The cheapest models will definitely have a harder time as complexity grows. With very large projects containing a lot of information and a long rant from me, lighter models can find it harder to balance content retention, removing the least important rambling, and structure, especially as the project gets larger.

This is a risk with these short tests: the project is sufficiently small that probably [unsure: an EC or a light model] will perform much better than it can in a larger project. In larger projects, a heavy model also becomes much more expensive.

- We might have to experiment with smarter models. [tentative]
- Medium models might be a good middle ground between capability and cost. This is just brainstorming. [tentative]
