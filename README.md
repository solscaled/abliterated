# Abliteration

Rent a GPU by the hour, load an open model on it and chat with it. Accounts need only a username and a password. Payment is in SOL or USDC on Solana.

The code is small enough to read in one sitting: accounts, deposits, renting, chat and refunds.

## How it works

1. **Deposit.** Each account has its own Solana address, derived from a master seed. "Check for deposits" reads the chain, credits each payment once in US dollars, and moves it to the main wallet (`lib/wallet.ts`).
2. **Rent.** The app picks a low-priced free GPU that fits the model on the [Nosana](https://nosana.com) network, takes payment for the chosen hours and funds the job (`lib/models.ts`, `lib/nosana.ts`, `lib/rentals.ts`).
3. **Start.** The GPU downloads the model from Hugging Face and runs it with llama.cpp, behind a random key made for that rental. The progress bar is an estimate.
4. **Chat.** Messages go through the server to your GPU and stream back. History is kept in Postgres in readable form (`app/api/[...p]/route.ts`).
5. **Stop.** Unused time is refunded. A model that never loads is free.

## Setup

You need Node 22 and Postgres.

1. Create the database and its tables:

   ```sh
   createdb abliteration
   psql abliteration -f lib/schema.sql
   ```

2. Install, then copy the settings file:

   ```sh
   npm install
   cp .env.example .env.local
   ```

3. Make the three keys, and paste the output over the empty lines in `.env.local`:

   ```sh
   node -e 'const { randomBytes: r } = require("crypto"), { Keypair } = require("@solana/web3.js"); console.log(`MASTER_SEED=${r(32).toString("hex")}\nTREASURY_KEY=[${Keypair.generate().secretKey}]\nCRON_SECRET=${r(24).toString("hex")}`)'
   ```

   Set `DATABASE_URL` too if your database is elsewhere. The other settings are optional.

4. Build and start, then open http://localhost:3000:

   ```sh
   npm run build
   npm start
   ```

### With real money

- Back up `MASTER_SEED` and `TREASURY_KEY`. Losing them loses the funds, and anyone who has them can take the funds.
- Send about 0.05 SOL to the main wallet, the one `TREASURY_KEY` belongs to. It pays network fees.
- Serve it over HTTPS, and call `GET /api/cron` every minute with the header `Authorization: Bearer <CRON_SECRET>`. This finishes rentals when nobody has the page open.

### Without money

Set `MOCK_GPU=1` in `.env.local` to use a fake GPU and a pretend model. Prices still come from the public internet. In one terminal run `npm run mock`, in another `npm start`, and in a third:

```sh
npm run check
```

It signs up, rents, chats, stops and checks the refund. To click around yourself, sign up and give yourself a test balance:

```sh
psql abliteration -c "UPDATE users SET balance = 5000000 WHERE username = 'yourname'"
```

## The hosted service

This repository is the open-source core. The hosted service at https://abliteration-ai.vercel.app is run separately and includes additional code that is not here, such as an admin panel, where administrators can read chats and see accounts and balances, and a log of site visits. Its [privacy policy](https://abliteration-ai.vercel.app/privacy) explains both.

## License

[MIT](LICENSE)
