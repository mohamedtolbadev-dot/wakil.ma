This is a [Next.js](https://nextjs.org) project bootstrapped with [`create-next-app`](https://github.com/vercel/next.js/tree/canary/packages/create-next-app).

## Getting Started

First, run the development server:

```bash
npm run dev
# or
yarn dev
# or
pnpm dev
# or
bun dev
```

Open [http://localhost:3000](http://localhost:3000) with your browser to see the result.

You can start editing the page by modifying `app/page.js`. The page auto-updates as you edit the file.

This project uses [`next/font`](https://nextjs.org/docs/app/building-your-application/optimizing/fonts) to automatically optimize and load [Geist](https://vercel.com/font), a new font family for Vercel.

## Learn More

To learn more about Next.js, take a look at the following resources:

- [Next.js Documentation](https://nextjs.org/docs) - learn about Next.js features and API.
- [Learn Next.js](https://nextjs.org/learn) - an interactive Next.js tutorial.

You can check out [the Next.js GitHub repository](https://github.com/vercel/next.js) - your feedback and contributions are welcome!

## Deploy on Vercel

The easiest way to deploy your Next.js app is to use the [Vercel Platform](https://vercel.com/new?utm_medium=default-template&filter=next.js&utm_source=create-next-app&utm_campaign=create-next-app-readme) from the creators of Next.js.

Check out our [Next.js deployment documentation](https://nextjs.org/docs/app/building-your-application/deploying) for more details.

## Google Sheets order integration

Configure these server environment variables before connecting a merchant account:

```env
GOOGLE_SHEETS_CLIENT_ID=
GOOGLE_SHEETS_CLIENT_SECRET=
GOOGLE_SHEETS_REDIRECT_URI=https://your-domain.example/api/integrations/google-sheets/oauth/callback
NEXT_PUBLIC_GOOGLE_PICKER_API_KEY=
TOKEN_ENCRYPTION_KEY=
CRON_SECRET=
```

Enable the Google Sheets API, configure the exact OAuth redirect URI in Google Cloud, and restrict the Picker API key to the production domain. Keep `TOKEN_ENCRYPTION_KEY` stable and private; it protects stored OAuth tokens. The browser receives only a short-lived access token when opening the Google Picker.

The scheduled endpoint `/api/cron/google-sheets-sync` requires `CRON_SECRET`. Vercel Cron runs it every five minutes; each spreadsheet integration can poll at a longer configured interval. The deployment plan must support this cron frequency. Orders are only messaged when the mapped WhatsApp opt-in cell is affirmative and the merchant has configured an approved Meta template or Twilio Content SID.

Apply the Google Sheets Prisma migration through the normal deployment process after reviewing the target database. Do not run `prisma migrate reset` against production.
