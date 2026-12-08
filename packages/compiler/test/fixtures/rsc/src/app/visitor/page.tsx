import { apiFor, everyone, getApi, getForwardingApi, getPlainApi, getServiceApi, publicApi } from './api';

export default async function Page() {
  const apis = [everyone, publicApi, getServiceApi(), await getApi(), await getForwardingApi(), apiFor(new Request('http://localhost')), getPlainApi()];
  return <main>{apis.length}</main>;
}
