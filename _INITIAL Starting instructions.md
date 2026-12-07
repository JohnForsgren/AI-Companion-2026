C:\Users\john_\Documents\_PROGRAMMING\AI Companion Plugin [2026 App]\_INITIAL Starting instructions.md

I believe the RPA is this: 
C:\Users\john_\Documents\_PROGRAMMING\Fullstack_Apps\ChatJoy_Image_Generator\tools\RPA-Desktop-Resumer 



# ======= INITIAL BRAIN DUMP =======

## Ai agent.
CONTEXT: I have been slacking for too long now with my submission to an AI agent regarding my application idea for a general AI assistant. So now I will send it even though the description isn't really done. 

## The free context due to the Claude Credit reset.
As it happens, it is now the 7th of december and I have a credit reset that expires 10th of december 

"Full reset Expires Dec 10, 11:00 PM GMT+1" -> CRUCIALLY I must be sure that I actually use this credit before it expires. I work full time 8-17 local time in Sweden now, so it must happen outside of office. I need to add to my own calendar when this is done so that I do it in time. 


## Broad planning:
- Basically, for the moment, my intention is that I want the AI agent (you) to do most of the work in this session, since the project already has a detailed scope. I basically want to limit my work to answering like 5-10 basic questions questions to clarify details and steer directions, as the scope is pretty broad. I do not have lots of time at this point to do a bunch of decisions. 
- So the goal is to simply use the documentation I have on the project idea (which is extensive) and create an app based on that. Crucially, the app should be operated on across many sessions, so it is important that there are good documentation / handovers to the agents so that when a new session begins, the agent can for example: (1) Use existing handovers to get back to speed; both on what the long term goals are and what the short term / immediate goals for the coming 1-3 sessions are. (2) A documentation for specific insights that are not necessarily relevant to read every session, 

- Additionally, I want the AI to use its own drive/intelligence to create the project. A limitation of AI agents nowadays is often that they take large projects like this and rush it, leaving an app which isn't finished with many of the tasks only done in a basic half-way sense.

- IMPORTANT: Running autonomosuly: The intention here is that i should be able to spend up all my credits b eforee the 10th of september on this. For this to happen, Claude needs to restart itself. For this, the RPA tool can be used - though i believe claude as part of the RPA tool work created an alternative solution for itself. I am 99% sure whatever solution was finally picked was tested and worked fairly reliably; I.e it must be able to restart itself without user intervention. 

    * NOTE: I have not properly tested permissions; A legitimate issue if claude starts a new chat is that it may not have certain permissions in the new chat, which creaetes complication. Restarting thee same chat can work, but is certainly not ideal as it consumes credits faster. 


## Broad app ideas:
- I want this solution to focus primarily on the voice to text and agentic discussion functionality. I.e areas that are NOT in focus include: 
    * An agent swarm doing google searches
    * Presenting the information with fancy easy to read UI (Some UI elements can be used to present the data, but it is not the focus)
    * Targeting specific consumers who are not tech-savvy (which is a potential future goal with the app, but not prio at the moment)


- The first goal is just to achieve the speech to text aspect: I.e very broadly, the application is able to: 
	1. Allow the user to talk to a chatbot through voice (though text can also b e present).  
	2. The chatbot is able to take what the user says and has a good prompt for putting together what the user said; Ideally this should work even for larger works, as described in the document; e.g if I am writing a book (through speech) I can say "And now on the character definition sheet, add that Jessica is from Great Britain and [...]" and the bot is able to understand where it should put this new content. This turns potentially hours of talk into clean documents. The actual transcribed text is also stored for backup purposes (as it takes very little space), but isn't the primarily managed stuff. 
    
    * RESULT: The basic vision is that the user can easily pick up where they can simply speakfor several hours to an agent which can assist them by being a discussion partner, and over time builds up their unorganized throughts into structured documents that retain what the user said as described in the task document.s 

    * IDEALLY: it should be accessible from multiple devices. 

    * Connections: NOTE: If these require lots of time for setup or cost too much money; investigate free solutions to use temporarily 
        * API for chatbot
        * API for great Transcriptions (Openai Whisper, or Whispr AI both seem to be promising candidates)
        * Connection to Gdrive, or an alternative document tool.  

## THINGS I MUST DO: 
- [done] Identify the specific task documents: https://drive.google.com/drive/u/0/folders/1IUhH8HirArAKKWAq2Xxbq2wPLYFc4T-z -> AI Companion
- [done] Grant the mordaut Gdrive account access to the session.

- Create a git so that I can send this to my git repo (Less critical in the near term)  [Can be done later] 