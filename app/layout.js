import './globals.css';

import Providers from '@/store/Providers';

export const metadata = {
  title: 'PulseBoard — Analytics Dashboard',
  description:
    'A web analytics dashboard for a fictional ed-tech platform, running on synthetic data generated with Faker.js.',
};

export const viewport = {
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body className="min-h-screen antialiased">
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
