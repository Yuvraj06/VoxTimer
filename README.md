# Vox Timer

The Focus timer from [Vox](https://vox.yuvrajbakshi.com) as its own website: **timer.yuvrajbakshi.com**.

- A Pomodoro timer from 10 to 60 minutes. When the goal is reached it keeps going into overtime: it turns gold,
  shows a minus sign and counts up from 00:00. Finish saves the whole session, overtime included.
- Breaks: short and long break lengths, and how often the long break comes, are set in the gear panel.
  A steel tongue drum plays when a session ends and when a break ends (or a simple chime).
- Flow is the time focused without a break. Overtime adds to it, and Skip break carries it into the next session
  if that starts within 10 minutes.
- Every session drops an ice marble into a pile you can pick up and throw. The marble gets better with flow:
  short, classic, long, deep (60 min) and aurora (90 min or more). 5 or more minutes of overtime adds gold sparkles.
  Giving up after 5 minutes leaves a frosted marble.
- Stats: today, this week, streak, best flow, overtime, given up, and a bar per day.
- Full screen with four looks (Glow, Ring, Tide as a flip clock, Mist) and a floating picture in picture timer.

## Same account as Vox

It uses the same Supabase project, tables and login as Vox. `shared-auth.js` keeps the login in a cookie for all
of yuvrajbakshi.com, so signing in on vox.yuvrajbakshi.com or timer.yuvrajbakshi.com signs in both, and signing
out signs out both. The same file is in the Vox repository as `Web/shared-auth.js`: keep the two copies the same.

Sessions are saved in the `focus_sessions` table. Its SQL lives in the Vox repository:
`Supabase/migrations/003_focus_sessions.sql` and `004_focus_flow.sql`.

## Files

Static files, no build step:

- `index.html` page shell
- `app.js` login and small helpers
- `focus.js` the timer, marble pile, stats, full screen, floating timer and debug panel
- `base.css` the Vox look: scenery behind smoky dark glass, one ice blue accent
- `focus.css` the timer's own styles
- `shared-auth.js` the login shared with Vox
- `scenery.jpg` the background

## Run it on your computer

From this folder:

```
python3 -m http.server 8788
```

Then open http://127.0.0.1:8788. Run Vox on port 8787 at the same time and the two share the login locally too.

Testing helpers, only on 127.0.0.1 or localhost:

- http://127.0.0.1:8788/?fast makes every minute last one second.
- A few test marbles are in the pile. They are never saved.
- The Debug button at the bottom left changes the time left, jumps to the goal or into overtime, speeds the clock
  up, drops test marbles, plays the sounds and switches looks. "Reset timer" puts the clock back to real time.
