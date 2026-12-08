import { startQuery } from './graphql';

// The bell: notifications, each linking to a ticket.
export function BellMenu() {
  const notifications = startQuery().notifications({ first: 10 });
  return (
    <ul id="bell">
      {notifications.map((notification) => (
        <li key={notification.id}>{notification.read ? '' : '*'}{notification.text} #{notification.ticket.id}</li>
      ))}
    </ul>
  );
}
