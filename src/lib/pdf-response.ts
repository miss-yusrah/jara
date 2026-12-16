/** A PDF download response with a tidy file name. */
export function pdfResponse(pdf: Buffer, name: string): Response {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'jara'
  return new Response(new Uint8Array(pdf), {
    headers: { 'content-type': 'application/pdf', 'content-disposition': `attachment; filename="${slug}.pdf"`, 'cache-control': 'private, no-store' },
  })
}
