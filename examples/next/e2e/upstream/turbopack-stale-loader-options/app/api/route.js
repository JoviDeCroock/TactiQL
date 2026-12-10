import { message } from '../message.js';

export function GET() {
  return Response.json({ message });
}
