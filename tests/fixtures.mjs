// Sample share links used by the unit tests and the config generator.

export const UUID = 'b831381d-6324-4d53-ad4f-8cda48b30811';
export const PBK = 'SbVKOEMjK0sIlbwg4akyBg5mL5KZwwB-ed4eEE7YnRc';

export const LINKS = {
  vlessRealityVision:
    `vless://${UUID}@203.0.113.10:443?encryption=none&flow=xtls-rprx-vision&security=reality&sni=www.microsoft.com&fp=chrome&pbk=${PBK}&sid=6ba85179e30d4fc2&spx=%2F&type=tcp&headerType=none#%F0%9F%87%A9%F0%9F%87%AA%20Germany%20Reality`,
  vlessXhttpReality:
    `vless://${UUID}@example.com:443?type=xhttp&security=reality&pbk=${PBK}&sid=ab&sni=yahoo.com&fp=firefox&path=%2Fxh&mode=stream-one&extra=%7B%22xPaddingBytes%22%3A%22100-1000%22%7D#xhttp`,
  vlessWsTls:
    `vless://${UUID}@cdn.example.com:443?type=ws&security=tls&sni=cdn.example.com&host=cdn.example.com&path=%2Fws%3Fed%3D2048&alpn=h2%2Chttp%2F1.1&fp=chrome#ws tls`,
  vlessGrpc:
    `vless://${UUID}@[2001:db8::1]:8443?type=grpc&security=tls&serviceName=grpc-svc&mode=multi&sni=g.example.com#grpc v6`,
  vlessHttpupgrade: `vless://${UUID}@hu.example.com:80?type=httpupgrade&security=none&path=%2Fup&host=hu.example.com#hu`,
  vlessPq: `vless://${UUID}@pq.example.com:443?type=tcp&security=reality&pbk=${PBK}&sni=pq.example.com&pqv=${Buffer.alloc(1952, 7).toString('base64url')}&encryption=none#pq`,
  vmessWs:
    'vmess://' +
    Buffer.from(
      JSON.stringify({
        v: '2', ps: 'VMess WS', add: 'vm.example.com', port: '443', id: UUID, aid: '0', scy: 'auto', net: 'ws',
        type: 'none', host: 'vm.example.com', path: '/vm', tls: 'tls', sni: 'vm.example.com', alpn: '', fp: 'chrome',
      }),
    ).toString('base64'),
  trojan: 'trojan://p%40ss%2Bword@tr.example.com:443?security=tls&sni=tr.example.com&type=tcp#Trojan',
  ss2022: 'ss://2022-blake3-aes-128-gcm:YctPZ6U7xPPcU%2Bgp3u%2BTpg%3D%3D@ss.example.com:8388#SS 2022',
  ssLegacy: `ss://${Buffer.from('aes-256-gcm:secret').toString('base64url')}@1.2.3.4:8388#SS legacy`,
  ssWhole: `ss://${Buffer.from('chacha20-ietf-poly1305:pw@5.6.7.8:443').toString('base64')}#whole`,
  hy2: 'hysteria2://letmein@hy.example.com:443/?sni=hy.example.com&obfs=salamander&obfs-password=cry&alpn=h3#HY2',
  hy2Short: 'hy2://pass@hy.example.com:20000,30000-31000?insecure=1#hop',
};
