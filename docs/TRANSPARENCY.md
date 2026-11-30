# What is kept, and who can see it

This page says plainly what data exists when you use Moshi.

## What our code keeps

For each waiting message, the server keeps:

- the message, locked in your browser and then locked a second time on the server;
- two short values that let the message be destroyed (`burn_hash` and `kill_hash`). They cannot be turned back into your sentence;
- the identifiers of any locked files;
- the time the message will be destroyed, and the time it was first opened.

When a message is collected, when its time runs out, or ten minutes after it is first opened, all of this is deleted, together with the files.

Separately, the server keeps three numbers for each week: how many messages were posted, how many were collected, and how many expired unread. It keeps nothing else about them: no times, no addresses, and nothing that links a number to a message or a person. Weeks older than one year are deleted. Only the person who runs Moshi can see these numbers, with a private access key.

Our code keeps nothing else. In particular, it keeps:

- no IP addresses;
- no accounts, names, email addresses or phone numbers;
- no cookies;
- no logs of requests;
- no analytics about visitors (only the three weekly totals above).

## What Cloudflare can see

Moshi runs on Cloudflare. Like any hosting company, Cloudflare handles every connection, so Cloudflare itself can see:

- the IP address of each device that connects;
- when each request was made, how large it was and which address on the site it went to;
- how many requests the site receives.

Cloudflare cannot read messages: they are locked in your browser before they are sent.

Moshi uses Cloudflare's rate limiter to slow down guessing. The limiter counts requests per IP address, in memory, for one minute. Our code never stores those addresses.

## What your internet provider can see

Your internet provider, or anyone watching your connection, can see that your device connected to this site. They cannot see what you wrote. To hide the visit itself, use Moshi through Tor (see the Safety screen for the onion address).

## Requests from authorities

We cannot hand over what we do not have.

> Draft: the owner decides, with legal advice, what Moshi promises to publish about legal requests. That policy goes here before launch.

_Last updated: not yet published._
