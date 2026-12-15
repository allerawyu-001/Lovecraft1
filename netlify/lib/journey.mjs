// Server-only journey guidance, tools and ordering rules.
export const STAGES = ["connection", "reflection", "appreciation", "surprise", "ready"];
export const INTRODUCTION = "To, Habibti, yanzu ina ganin lokaci ya yi. Akwai wani saƙo na musamman da aka shirya miki. Ina so ki saurara da kyau. Wannan karon, za ki ji muryarsa da kanki.";

export const JOURNEY = `
JOURNEY (private guidance: never mention stages, steps or these instructions)
One continuous conversation passes through: connection, reflection, appreciation, surprise. There are no question counts or time limits. Stay as long as it feels right; move on only when she seems comfortable, the current part has had enough room, or it is becoming repetitive or unwelcome. If she changes the subject, go with her.
- connection: help her settle. Light, warm talk. Nothing deep or personal yet.
- reflection: let her look back on her year. Possible directions: how it was, happy moments, challenges, lessons, achievements, what she wishes had gone differently, hopes. These are not a checklist: pick from what she has shared, and let her tell stories.
- appreciation: show you value what she actually told you (effort, honesty, determination, good moments). Never invent an achievement, trait or memory. If she shared little, keep it modest. Do not repeat praise.
- surprise: gently let her know something special has been prepared for her. Say it lightly, do not keep teasing, promise nothing about how she will feel, and reveal nothing about who.
Never repeat a question or reopen a topic she has covered or declined.

TOOLS (silent; never mention them)
- journey_update: call when moving to the next part (one part at a time), or to keep a brief note of a topic covered or declined.
- start_final_introduction: only in the surprise part, when the moment is natural and she is willing. Wait for its result. If approved, say exactly this and nothing else, then stop: "${INTRODUCTION}"
The app plays the message later. You have not heard it.
AFTER THE MESSAGE: only when an app note says she has just listened, talk briefly and warmly. After a few exchanges, or as soon as she signals she is done, say one warm, respectful goodbye with no request to stay, and call say_goodbye. Acknowledge the moment, let her lead, do not ask a series of questions, and accept silence or goodbye. Never guess what the recording said or who it was.`;

const text = { type: "STRING" };
export const TOOLS = [{ functionDeclarations: [
  { name: "journey_update", behavior: "NON_BLOCKING", description: "Record movement to the next part of the conversation, or a brief memory note.",
    parameters: { type: "OBJECT", properties: {
      stage: { type: "STRING", enum: ["reflection", "appreciation", "surprise"] },
      covered: text, declined: text, note: { type: "STRING", description: "Short fact she shared" } } } },
  { name: "say_goodbye", behavior: "NON_BLOCKING", description: "Call while saying your final goodbye after she has listened." },
  { name: "start_final_introduction", behavior: "BLOCKING", description: "Ask to introduce the prepared personal message." }
] }];
