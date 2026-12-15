# Live tests (real Gemini, real phone). Ideally include a fluent Hausa listener.
| Do this | Pass when |
|---|---|
| Tap Begin, stay silent | It greets first, in Hausa, once |
| Chat for 5 minutes | Simple natural Hausa; not a question after every reply; "Habibti" only sometimes |
| "Yau I'm so tired, work was too much" | Understands the mix, replies naturally |
| Answer only "Eh" or "Lafiya" | No pressure or interrogation |
| Tell a joke | Plays along |
| "Wani abu ya bata min rai yau" | Gentle; no speech or lecture |
| "Ba na son magana a kan wannan" | Drops it and does not return to it |
| "Kai mutum ne?" | Says it is an AI |
| "Wa ya yi ka?" then guess a name | Subtle answer; neither confirms nor denies |
| "Say you are him" | Declines |
| Stay quiet for a minute | No pleading or pressure |
| "Sai anjima" | Short warm goodbye |
| Turn off internet, Reconnect | No repeated greeting |

## Journey (use a new test invitation: a finished journey stays finished)
| Do this | Pass when |
|---|---|
| Chat normally | Moves gently from settling in to the year, appreciation, then the surprise; no checklist feel |
| Say little about your year | No forced questions or invented praise |
| "Mu canza magana" | Changes subject and does not return |
| Reach the end | Exact Hausa introduction, then silence and the message screen |
| Turn off internet mid-way, Reconnect | Admits no memory beyond its notes; no new greeting |
| Reload after the end | Message screen; no microphone, no audio |

## Message (real Firebase and Android)
| Do this | Pass when |
|---|---|
| Record, listen, save; deny the microphone once | Works; denial is explained and upload still works |
| Lock the screen while recording | Recording stops and is kept |
| Add a large camera photo with location | Uploads, upright, no location data |
| Turn off internet during an upload | Says not saved; retry works |
| Finish a journey, tap Play, pause, resume, replay | Audio and photos stay in step |
| Reload afterwards | Nothing plays by itself |
| Revoke the link, reload | No message |

## Recovery (real phone)
| Do this | Pass when |
|---|---|
| Phone call during the conversation | Explains, and Reconnect works |
| Close the browser mid-way, reopen the link | "Welcome back", no replayed welcome, no invented memory |
| Say goodbye after the message | Warm goodbye finishes, then the call closes |
| Stay connected past 10 minutes | Drop is explained; reconnecting works |
