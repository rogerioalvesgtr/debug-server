# Debug Server

Testador de webhooks, API mock e proxy de inspeção, feito com Express.

- **Capturar**: aponte qualquer webhook ou cliente para o servidor e veja método, URL, query, headers (com a caixa original e os repetidos), corpo (JSON, form, texto ou binário; gzip/br/deflate decodificados), IP e tempo.
- **Mock**: simule uma API real com regras de método + caminho e respostas com template.
- **Proxy**: repasse para a API real e veja os 4 passos: cliente → debug → API → debug → cliente.
- **Gravar → simular**: em uma requisição feita pelo proxy, use “Criar mock com esta resposta”. A partir daí a API falsa responde igual à real, sem precisar dela.
- **Reenviar** uma requisição capturada para qualquer URL e **copiar como cURL**.
- Interface em tempo real (SSE), sem etapa de build.

## Rodar

```bash
npm install
npm start          # ou: npm run dev (reinicia ao editar)
```

- Endpoint (qualquer método/caminho): `http://localhost:3000/...`
- Interface: `http://localhost:3000/__debug/`

### Variáveis de ambiente

Crie um `.env` na raiz do projeto (veja `.env.example`). Ele é carregado automaticamente, não importa de qual diretório o processo seja iniciado. Variáveis já definidas no ambiente (systemd, docker, pm2) têm prioridade sobre o arquivo. Para usar outro arquivo, defina `ENV_FILE=/caminho/.env`.

| Variável | Padrão | Descrição |
|---|---|---|
| `PORT` | `3000` | Porta de captura/mock/proxy |
| `HOST` | `0.0.0.0` | Interface de rede |
| `ADMIN_PREFIX` | `/__debug` | Caminho reservado para a UI/API admin |
| `ADMIN_PORT` | — | Se definido, a UI roda nessa porta e nenhum caminho fica reservado na porta principal |
| `ADMIN_USER` / `ADMIN_PASS` | — | Basic auth na UI. **Use se o servidor estiver exposto na internet** (a UI mostra tokens e headers recebidos) |
| `BODY_LIMIT` | `10mb` | Tamanho máximo de corpo aceito |
| `DATA_DIR` | `./data` | Onde ficam `rules.json`, `settings.json` e `requests.jsonl` |
| `PUBLIC_URL` | — | URL pública mostrada na UI (ex.: atrás de ngrok ou de um proxy reverso) |

## Regras

As regras são avaliadas de cima para baixo e a primeira que casar responde. Se nenhuma casar, vale a ação padrão definida em Configurações: só capturar, ou repassar para o proxy padrão.

**Caminho:** `/api/users/:id` (parâmetro), `:id?` (opcional), `*` (qualquer coisa dentro de um segmento), `/api/**` (qualquer coisa, inclusive `/`), ou uma regex começando com `^` (grupos nomeados viram params).

**Condições extras (opcionais):** headers obrigatórios (o valor precisa *conter* o texto informado), query obrigatória e “corpo contém”.

**Templates do mock** (também valem nos headers):

```
{{params.id}} {{query.page}} {{headers.authorization}} {{body.cliente.nome}} {{body.itens[0].id}}
{{json body.cliente}} {{default query.page 1}} {{method}} {{path}} {{url}}
{{uuid}} {{now}} {{timestamp}} {{unix}} {{randomInt 1 100}}
```

**Proxy:** destino `https://api.x.com/v2` + remover prefixo `/x` faz `/x/clientes?id=1` virar `https://api.x.com/v2/clientes?id=1`. O método, os headers e o corpo vão sem alteração (os bytes são repassados como chegaram, inclusive comprimidos). Só o `Host` muda. Você pode adicionar ou sobrescrever headers (ex.: um token real) e ignorar erro de TLS.

As regras podem ser exportadas e importadas em JSON pela UI, ou editadas direto em `data/rules.json`.

## Fluxo típico para simular uma API X

1. Crie uma regra **proxy** `ANY /**` → `https://api-x.com`.
2. Aponte sua aplicação para `http://localhost:3000` e use normalmente. Tudo aparece na UI, com o request e o response.
3. Em cada chamada importante, clique em **Criar mock com esta resposta**. O mock entra no topo da lista, então ganha do proxy.
4. Desative o proxy. Agora sua aplicação conversa com a API X falsa, com as mesmas respostas. Edite os mocks para simular erros (status 500, atrasos, campos diferentes).

## API admin (JSON)

Todas as rotas ficam em `/__debug/api`:

- `GET /requests` · `GET /requests/:id` · `DELETE /requests` · `DELETE /requests/:id`
- `POST /requests/:id/replay` `{ url, method?, headers?, insecure? }`
- `POST /requests/:id/to-mock`
- `GET|POST /rules` · `PUT|DELETE /rules/:id` · `POST /rules/reorder {ids}` · `POST /rules/import?mode=append|replace`
- `GET|PUT /settings` · `GET /events` (SSE)
