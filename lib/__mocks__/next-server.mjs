/**
 * Mock for next/server — provides NextResponse.json() for unit tests
 * without requiring the full Next.js runtime.
 */

export class NextResponse extends Response {
  static json(body, init = {}) {
    const { status = 200, headers: extraHeaders = {} } = init
    const responseHeaders = new Headers(extraHeaders)
    responseHeaders.set('content-type', 'application/json')
    return new NextResponse(JSON.stringify(body), {
      status,
      headers: responseHeaders,
    })
  }
}
