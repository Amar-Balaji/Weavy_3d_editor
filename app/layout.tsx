import './globals.css';

export const metadata = {
  title: '3D Scene Composer → Weavy',
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
