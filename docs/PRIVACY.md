# Privacy policy — Schoty iOS app

Effective 2026-12-05. Applies to the Schoty iOS app and its widgets.

Schoty is self-hosted. The app is a client for a Schoty server that you, your employer or another organization runs (the "operator"). The developer of the app runs no service the app talks to and receives no data from it.

## What the app sends, and where

The app sends data **only to the server you sign in to**, over HTTPS:

- your account (email address, display name, user ID), which that server already holds; you sign in on the server's own web page in the system browser;
- what you create or change: issues, comments, fields, attachments (files and photos you choose) and similar work content;
- if you turn on push notifications on that device: the device's Apple push token, bound to your session on that server; and when you follow an agent run with a Live Activity, that activity's push token.

The server's operator controls that data and how long it is kept; their privacy policy applies to it. Ask them to export or delete your account.

The operator's server may forward work content to services the operator configures, such as AI model providers, GitHub or GitLab, and Apple Push Notification service. The server sends nothing to the developer. If the publisher of the app also runs a server (for example a demo or App Review instance), data on that server is covered by that server's operator policy, like any other server.

## Push notifications

Push is off until you turn it on in the app. The operator's server sends notifications through Apple Push Notification service (APNs) with the operator's own Apple credentials. A push carries no issue text, names or links: a generic alert, the unread count and opaque identifiers the app uses to fetch the notification from your server.

## What stays on the device

Sign-in tokens are stored in the iOS Keychain. The app remembers the last-opened organization and project, and keeps a small snapshot for the widgets (shared with the widget extension through an App Group, without credentials). Removing an account in the app deletes its tokens from the device.

## What the app does not do

No analytics, advertising, tracking, crash reporting, or third-party SDKs that collect data. No location, contacts, microphone or camera access; photos are chosen with the system picker, which shares only the photos you pick.

## Changes and contact

Changes are made in this file in the project's repository; its history shows every version. Questions: open an issue as [SUPPORT.md](SUPPORT.md) describes.
