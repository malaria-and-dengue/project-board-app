# project-board-app (Majenda)

The installable shell for the board: it shows the board in a frame and handles notifications.
Served by GitHub Pages from `main`. No build step: edit and push. It holds no links, keys or board data.

- `index.html` asks for the board link once and keeps it on the phone. The board says hello from inside
  the frame (`postMessage`), shows its own Notifications button and asks this page to open the panel.
  Until it says so (an older or unreachable board), a Notifications bar shows here instead.
- `sw.js` shows the push notification.
- The board itself and its server are in a separate private repository.
