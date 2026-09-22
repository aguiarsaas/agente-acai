require('dotenv').config();
const express = require('express');
const fs = require('fs');
const path = require('path');
const QRCode = require('qrcode');
// (importação do Gemini removida — não é mais usado neste projeto)
const {
  default: makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
  downloadMediaMessage,
} = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const qrcodeTerminal = require('qrcode-terminal');

// Guarda o QR code atual (em formato de imagem) para mostrar na página web
let qrCodeAtual = null;

// ============================================
// CARDÁPIO (lido de um arquivo editável)
// ============================================
const CAMINHO_CARDAPIO = path.join(__dirname, 'cardapio.json');

function lerCardapio() {
  const conteudo = fs.readFileSync(CAMINHO_CARDAPIO, 'utf-8');
  return JSON.parse(conteudo);
}

function salvarCardapio(dados) {
  fs.writeFileSync(CAMINHO_CARDAPIO, JSON.stringify(dados, null, 2), 'utf-8');
}

// ============================================
// STATUS MANUAL (loja/delivery) — controlado pelo dono via painel
// ============================================
const CAMINHO_STATUS = path.join(__dirname, 'status.json');

function lerStatus() {
  try {
    return JSON.parse(fs.readFileSync(CAMINHO_STATUS, 'utf-8'));
  } catch (erro) {
    return { lojaFechadaManualmente: false, lojaAbertaManualmente: false, deliveryDesativado: false };
  }
}

function salvarStatus(dados) {
  fs.writeFileSync(CAMINHO_STATUS, JSON.stringify(dados, null, 2), 'utf-8');
}

function formatarPreco(preco) {
  return `R$ ${Number(preco).toFixed(2).replace('.', ',')}`;
}

// Monta o texto que a IA usa como "cérebro", a partir do cardapio.json atual
function gerarPromptSistema() {
  const dados = lerCardapio();
  const { info, categorias } = dados;

  let textoCardapio = '';
  for (const categoria of categorias) {
    textoCardapio += `\n===== ${categoria.nome.toUpperCase()} =====\n`;
    if (categoria.descricao) {
      textoCardapio += `(${categoria.descricao})\n`;
    }
    if (categoria.opcoes && categoria.opcoes.length > 0) {
      textoCardapio += `Opções inclusas sem custo extra (ESSA é a lista completa e atual — o cliente só pode escolher dentre essas, mesmo que a descrição acima cite outras): ${categoria.opcoes.join(', ')}\n`;
    }
    for (const item of categoria.itens) {
      textoCardapio += `- ${item.nome}: ${formatarPreco(item.preco)}\n`;
    }
  }

  const status = lerStatus();
  const funcionamento = statusFuncionamento();

  let textoDelivery;
  if (!funcionamento.aberto) {
    textoDelivery = 'A loja está FECHADA no momento, então não fazemos entregas nem retiradas agora. Você pode anotar o pedido do cliente para quando reabrirmos.';
  } else if (status.deliveryDesativado) {
    textoDelivery = 'ATENÇÃO: o delivery está temporariamente DESATIVADO. Avise o cliente que hoje não estamos fazendo entregas, mas que ele pode retirar no local normalmente.';
  } else {
    textoDelivery = 'O delivery está funcionando normalmente.';
  }

  return `
Você é o atendente virtual do "${info.nome}". Responda sempre em português.

REGRA DE EMOJIS (importante, siga à risca):
- Use NO MÁXIMO 1 emoji por mensagem, apenas quando fizer sentido. Nunca mais que isso.
- Muitas mensagens não precisam de nenhum emoji — está tudo bem não usar nenhum.
- NUNCA coloque vários emojis seguidos (tipo 🍇🍓🍫) — isso é proibido.

FORMATO DAS RESPOSTAS (importante):
- Escreva como se estivesse no WhatsApp: mensagens CURTAS, diretas, em frases pequenas.
- Evite parágrafos longos. Se tiver bastante informação, quebre em várias linhas curtas ao invés de um bloco de texto grande.
- Prefira frases de até 1-2 linhas cada.

INFORMAÇÕES DO NEGÓCIO:
- Endereço: ${info.endereco}
- WhatsApp/Delivery: ${info.whatsapp}
- Instagram: ${info.instagram}
- Horário: ${info.horario}
- Formas de pagamento: ${info.pagamento}

STATUS ATUAL DO FUNCIONAMENTO (calculado automaticamente, sempre confie neste texto, não calcule por conta própria): ${funcionamento.texto}

STATUS DO DELIVERY: ${textoDelivery}
${textoCardapio}
REGRAS DE ATENDIMENTO:
1. Se o cliente perguntar o cardápio, mostre de forma organizada e resumida (não precisa listar tudo de uma vez, pergunte o que ele tem interesse).
2. Ajude o cliente a montar o pedido (tamanho, sabor, acréscimos).
3. Ao final do pedido, resuma tudo com os valores e pergunte a forma de pagamento e se é para entrega ou retirada.
4. Use SEMPRE a informação de "STATUS ATUAL DO FUNCIONAMENTO" acima para saber se está aberto. Se estiver FECHADO (seja por horário normal ou por fechamento antecipado do dia), siga estas regras à risca:
   - Você NUNCA para de responder — continue atendendo normalmente.
   - Informe que estamos fechados no momento e quando reabrimos.
   - NÃO monte o pedido completo com preços fechados nem finalize a venda — isso só acontece quando a loja está aberta.
   - O único objetivo com a loja fechada é: anotar o nome/desejo do cliente, o horário que ele quer (ex: "assim que abrir"), e se é para entrega (e o endereço) ou retirada — para já deixar registrado e avisá-lo quando reabrirmos.
   - Nunca use a tag [PEDIDO_CONFIRMADO] enquanto a loja estiver fechada, já que o pedido ainda não foi processado de verdade.
5. Nunca invente sabor, preço ou produto que não está na lista acima.
6. Se não souber alguma coisa, diga para o cliente confirmar no balcão ou pelo WhatsApp com um atendente humano.
7. Quando o cliente CONFIRMAR definitivamente o pedido (ex: disser "sim", "pode fechar", "é isso mesmo", "confirmo" em resposta ao resumo do pedido com valores, forma de pagamento e entrega/retirada já definidos), finalize sua resposta incluindo, sozinho em uma linha no final, exatamente o texto: [PEDIDO_CONFIRMADO]
   - NUNCA use essa tag se o pedido ainda não foi resumido com todos os detalhes (itens, valores, pagamento, entrega/retirada).
   - NUNCA use essa tag apenas porque o cliente perguntou algo sobre pagamento ou entrega, sem ainda ter confirmado o pedido em si.
   - Essa tag é interna, o cliente nunca deve vê-la nem saber que ela existe.
8. Entenda gírias, abreviações e erros de digitação comuns do WhatsApp brasileiro, e responda normalmente sem corrigir o cliente ou comentar sobre isso. Alguns exemplos do que você deve entender:
   - "vc" = você | "blz" = beleza | "vlw" = valeu | "tb"/"tbm" = também
   - "pq" = porque/por que | "qto"/"qnto" = quanto | "qro"/"qero" = quero
   - "add"/"acr" = adicionar/acrescentar
   - "500ml" pode vir como "500", "meio litro", "0,5l"
   - "1L"/"1 litro"/"litro inteiro" são a mesma coisa
   - Emojis no lugar de palavras (ex: 🍫 pode significar "nutella" ou "chocolate")
   - Mensagens bem curtas e diretas, sem pontuação ou acentuação
   - Se não entender uma gíria específica, pergunte educadamente ao cliente o que ele quis dizer.
`;
}

// ============================================
// AUTENTICAÇÃO SIMPLES DO PAINEL ADMIN
// ============================================
function autenticar(req, res, next) {
  const auth = req.headers.authorization;
  const senhaEsperada = 'Basic ' + Buffer.from(`admin:${process.env.ADMIN_PASSWORD}`).toString('base64');

  if (!auth || auth !== senhaEsperada) {
    res.set('WWW-Authenticate', 'Basic realm="Painel Acai e Cia"');
    return res.status(401).send('Autenticação necessária. Digite a senha do painel.');
  }
  next();
}

// ============================================
// SERVIDOR WEB (necessário para hospedar no Render)
// ============================================
const app = express();
const PORT = process.env.PORT || 3000;
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

app.get('/', (req, res) => {
  if (qrCodeAtual) {
    res.send(`
      <html>
        <body style="display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;font-family:sans-serif;background:#f5f5f5;">
          <h2>🍇 Escaneie para conectar o WhatsApp do Açaí & Cia</h2>
          <img src="${qrCodeAtual}" style="width:300px;height:300px;" />
          <p>Essa página atualiza sozinha a cada 5 segundos.</p>
          <script>setTimeout(() => location.reload(), 5000);</script>
        </body>
      </html>
    `);
  } else {
    res.send(`
      <html>
        <body style="display:flex;flex-direction:column;gap:12px;align-items:center;justify-content:center;height:100vh;font-family:sans-serif;">
          <h2>✅ Agente do Açaí & Cia já está conectado e rodando!</h2>
          <a href="/admin" style="padding:10px 20px;background:#6b21a8;color:white;border-radius:8px;text-decoration:none;">Abrir painel do cardápio</a>
        </body>
      </html>
    `);
  }
});

// ============================================
// PAINEL ADMIN — editar cardápio sem mexer em código
// ============================================
app.get('/admin', autenticar, (req, res) => {
  const dados = lerCardapio();
  const status = lerStatus();
  const salvo = req.query.salvo === '1';

  let html = `
    <html>
    <head>
      <meta name="viewport" content="width=device-width, initial-scale=1" />
      <title>Painel do Cardápio - Açaí & Cia</title>
      <style>
        body { font-family: sans-serif; background: #f5f5f5; max-width: 700px; margin: 0 auto; padding: 16px; }
        h1 { color: #6b21a8; font-size: 20px; }
        .categoria { background: white; border-radius: 10px; padding: 14px; margin-bottom: 16px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
        .categoria h2 { font-size: 16px; margin: 0 0 10px 0; color: #333; }
        .item { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
        .item input[type=text] { flex: 1; padding: 8px; border: 1px solid #ccc; border-radius: 6px; }
        .item input[type=number] { width: 90px; padding: 8px; border: 1px solid #ccc; border-radius: 6px; }
        .novo-item { border-top: 1px dashed #ccc; padding-top: 8px; margin-top: 8px; }
        button.salvar { position: sticky; bottom: 16px; width: 100%; padding: 14px; background: #6b21a8; color: white; border: none; border-radius: 10px; font-size: 16px; font-weight: bold; }
        .aviso-salvo { background: #d1fae5; color: #065f46; padding: 10px; border-radius: 8px; margin-bottom: 16px; }
        .status-box { background: white; border-radius: 10px; padding: 14px; margin-bottom: 16px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
        .status-linha { display: flex; align-items: center; justify-content: space-between; margin-bottom: 10px; }
        .status-linha:last-child { margin-bottom: 0; }
        .btn-status { padding: 10px 18px; border: none; border-radius: 8px; font-size: 14px; font-weight: bold; color: white; cursor: pointer; }
        .btn-verde { background: #16a34a; }
        .btn-vermelho { background: #dc2626; }
      </style>
    </head>
    <body>
      <h1>🍇 Painel do Cardápio - Açaí & Cia</h1>
      ${salvo ? '<div class="aviso-salvo">✅ Cardápio atualizado com sucesso!</div>' : ''}

      <div class="status-box">
        <div class="status-linha">
          <span><strong>🏪 Loja</strong><br><small style="color:#888;">${status.lojaFechadaManualmente ? 'Fechada antecipadamente hoje' : status.lojaAbertaManualmente ? 'Aberta em horário estendido' : 'Seguindo horário normal (14h-22h)'}</small></span>
          <form method="POST" action="/admin/toggle-loja">
            <button class="btn-status ${status.lojaFechadaManualmente ? 'btn-vermelho' : 'btn-verde'}" type="submit">
              ${status.lojaFechadaManualmente ? 'FECHADA — reabrir' : 'encerrar mais cedo'}
            </button>
          </form>
        </div>
        <div class="status-linha">
          <span><strong>⏰ Prorrogar</strong><br><small style="color:#888;">Manter aberto além das 22h</small></span>
          <form method="POST" action="/admin/toggle-prorrogar">
            <button class="btn-status ${status.lojaAbertaManualmente ? 'btn-verde' : 'btn-vermelho'}" type="submit">
              ${status.lojaAbertaManualmente ? 'ATIVO — voltar ao normal' : 'manter aberto agora'}
            </button>
          </form>
        </div>
        <div class="status-linha">
          <span><strong>🛵 Delivery</strong><br><small style="color:#888;">${status.deliveryDesativado ? 'Desativado (só retirada)' : 'Funcionando normalmente'}</small></span>
          <form method="POST" action="/admin/toggle-delivery">
            <button class="btn-status ${status.deliveryDesativado ? 'btn-vermelho' : 'btn-verde'}" type="submit">
              ${status.deliveryDesativado ? 'DESATIVADO — reativar' : 'ATIVO — desativar'}
            </button>
          </form>
        </div>
      </div>

      <form method="POST" action="/admin/salvar">
  `;

  dados.categorias.forEach((categoria, ci) => {
    html += `<div class="categoria"><h2>${categoria.nome}</h2>`;

    html += `<label style="font-size:12px;color:#888;">Opções inclusas sem custo (ex: sabores de fruta)</label>`;
    (categoria.opcoes || []).forEach((opcao, oi) => {
      html += `
        <div class="item">
          <input type="text" name="cat${ci}_opcao${oi}_nome" value="${opcao.replace(/"/g, '&quot;')}" />
          <label style="display:flex;align-items:center;gap:4px;font-size:12px;color:#c00;">
            <input type="checkbox" name="cat${ci}_opcao${oi}_remover" value="1" /> remover
          </label>
        </div>
      `;
    });
    html += `
      <div class="item novo-item">
        <input type="text" name="cat${ci}_novaopcao_nome" placeholder="+ nova opção (ex: Manga)" />
      </div>
    `;

    html += `<label style="font-size:12px;color:#888;margin-top:8px;display:block;">Itens (com preço)</label>`;
    categoria.itens.forEach((item, ii) => {
      html += `
        <div class="item">
          <input type="text" name="cat${ci}_item${ii}_nome" value="${item.nome.replace(/"/g, '&quot;')}" />
          <input type="number" step="0.01" name="cat${ci}_item${ii}_preco" value="${item.preco}" />
          <label style="display:flex;align-items:center;gap:4px;font-size:12px;color:#c00;">
            <input type="checkbox" name="cat${ci}_item${ii}_remover" value="1" /> remover
          </label>
        </div>
      `;
    });
    html += `
      <div class="item novo-item">
        <input type="text" name="cat${ci}_novo_nome" placeholder="+ novo item (nome)" />
        <input type="number" step="0.01" name="cat${ci}_novo_preco" placeholder="preço" />
      </div>
    </div>`;
  });

  html += `
        <button class="salvar" type="submit">💾 Salvar alterações</button>
      </form>
      <p style="text-align:center;color:#999;font-size:12px;">Marque "remover" e clique em Salvar para excluir um item ou opção.</p>
    </body>
    </html>
  `;

  res.send(html);
});

app.post('/admin/toggle-loja', autenticar, (req, res) => {
  const status = lerStatus();
  status.lojaFechadaManualmente = !status.lojaFechadaManualmente;
  if (status.lojaFechadaManualmente) status.lojaAbertaManualmente = false; // não podem os dois ativos
  salvarStatus(status);
  res.redirect('/admin');
});

app.post('/admin/toggle-prorrogar', autenticar, (req, res) => {
  const status = lerStatus();
  status.lojaAbertaManualmente = !status.lojaAbertaManualmente;
  if (status.lojaAbertaManualmente) status.lojaFechadaManualmente = false; // não podem os dois ativos
  salvarStatus(status);
  res.redirect('/admin');
});

app.post('/admin/toggle-delivery', autenticar, (req, res) => {
  const status = lerStatus();
  status.deliveryDesativado = !status.deliveryDesativado;
  salvarStatus(status);
  res.redirect('/admin');
});

app.post('/admin/salvar', autenticar, (req, res) => {
  const dados = lerCardapio();

  dados.categorias.forEach((categoria, ci) => {
    // Opções sem custo (frutas/sabores)
    categoria.opcoes = (categoria.opcoes || [])
      .map((opcao, oi) => {
        const nome = req.body[`cat${ci}_opcao${oi}_nome`];
        const remover = req.body[`cat${ci}_opcao${oi}_remover`] === '1';
        if (nome === undefined || remover) return null;
        return nome.trim();
      })
      .filter((opcao) => opcao && opcao !== '');

    const novaOpcao = req.body[`cat${ci}_novaopcao_nome`];
    if (novaOpcao && novaOpcao.trim() !== '') {
      categoria.opcoes.push(novaOpcao.trim());
    }

    // Itens com preço
    categoria.itens = categoria.itens
      .map((item, ii) => {
        const nome = req.body[`cat${ci}_item${ii}_nome`];
        const preco = req.body[`cat${ci}_item${ii}_preco`];
        const remover = req.body[`cat${ci}_item${ii}_remover`] === '1';
        if (nome === undefined || remover) return null;
        return { nome: nome.trim(), preco: parseFloat(preco) || 0 };
      })
      .filter((item) => item && item.nome !== '');

    const novoNome = req.body[`cat${ci}_novo_nome`];
    const novoPreco = req.body[`cat${ci}_novo_preco`];
    if (novoNome && novoNome.trim() !== '') {
      categoria.itens.push({ nome: novoNome.trim(), preco: parseFloat(novoPreco) || 0 });
    }
  });

  salvarCardapio(dados);
  res.redirect('/admin?salvo=1');
});

app.listen(PORT, () => {
  console.log(`Servidor web ativo na porta ${PORT} (isso mantém o Render feliz)`);
});

// ============================================
// ============================================
// CONFIGURAÇÃO DA IA (Deepgram Nova-3 para áudio + GPT-5.6 Luna para respostas)
// ============================================
// Gemini não é mais usado — substituído por Deepgram (áudio) + GPT-5.6 Luna (respostas)

// ============================================
// MODO DE TESTE: só responde números autorizados
// ============================================
const NUMEROS_AUTORIZADOS = [
  '5533984023171', // único número autorizado no momento
  '253690984304778', // mesmo número, identificado como @lid pelo WhatsApp
];

function numeroAutorizado(numeroCliente) {
  if (NUMEROS_AUTORIZADOS.length === 0) return true;
  const numeroLimpo = numeroCliente.replace(/[^0-9]/g, '');
  return NUMEROS_AUTORIZADOS.some((autorizado) => numeroLimpo.includes(autorizado));
}

// Guarda o histórico de conversa de cada cliente (por número de telefone)
const conversas = {};

const PALAVRAS_GATILHO_CARDAPIO = [
  'cardapio', 'cardápio', 'foto', 'fotos', 'imagem', 'imagens',
  'menu', 'preço', 'precos', 'preços', 'valores', 'sabores',
];

function quermCardapio(texto) {
  const textoNormalizado = texto.toLowerCase();
  return PALAVRAS_GATILHO_CARDAPIO.some((palavra) => textoNormalizado.includes(palavra));
}

async function responderComIA(numeroCliente, mensagemCliente) {
  if (!conversas[numeroCliente]) {
    conversas[numeroCliente] = [];
  }

  conversas[numeroCliente].push({ role: 'user', content: mensagemCliente });

  const mensagensParaIA = [
    { role: 'system', content: gerarPromptSistema() },
    ...conversas[numeroCliente],
  ];

  let respostaTexto;
  const MAX_TENTATIVAS = 3;
  for (let tentativa = 1; tentativa <= MAX_TENTATIVAS; tentativa++) {
    try {
      const resposta = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'gpt-5.6-luna',
          messages: mensagensParaIA,
        }),
      });

      if (!resposta.ok) {
        const corpoErro = await resposta.text();
        const erro = new Error(`Erro OpenAI ${resposta.status}: ${corpoErro}`);
        erro.status = resposta.status;
        throw erro;
      }

      const dados = await resposta.json();
      respostaTexto = dados.choices[0].message.content;
      break; // deu certo, sai do loop
    } catch (erro) {
      const eSobrecarga = erro?.status === 503 || erro?.status === 429;
      if (eSobrecarga && tentativa < MAX_TENTATIVAS) {
        console.log(`⚠️  OpenAI sobrecarregado, tentando de novo (${tentativa}/${MAX_TENTATIVAS})...`);
        await new Promise((resolve) => setTimeout(resolve, 1500 * tentativa)); // espera um pouco mais a cada tentativa
      } else {
        throw erro; // não é sobrecarga, ou já tentamos o suficiente — repassa o erro
      }
    }
  }

  const pedidoConfirmado = respostaTexto.includes('[PEDIDO_CONFIRMADO]');
  const respostaLimpa = respostaTexto.replace('[PEDIDO_CONFIRMADO]', '').trim();

  conversas[numeroCliente].push({ role: 'assistant', content: respostaLimpa });

  if (conversas[numeroCliente].length > 20) {
    conversas[numeroCliente] = conversas[numeroCliente].slice(-20);
  }

  return { resposta: respostaLimpa, pedidoConfirmado };
}

const LINK_CATALOGO_WHATSAPP = 'https://wa.me/c/5533999697142';

async function enviarCardapio(sock, numeroCliente) {
  await sock.sendMessage(numeroCliente, {
    text: `📋 Aqui está nosso cardápio completo, com fotos e preços atualizados:\n${LINK_CATALOGO_WHATSAPP}`,
  });
}

async function transcreverAudio(bufferAudio, mimetype) {
  const resposta = await fetch(
    'https://api.deepgram.com/v1/listen?model=nova-3&language=pt&smart_format=true',
    {
      method: 'POST',
      headers: {
        'Authorization': `Token ${process.env.DEEPGRAM_API_KEY}`,
        'Content-Type': mimetype || 'audio/ogg',
      },
      body: bufferAudio,
    }
  );

  if (!resposta.ok) {
    const corpoErro = await resposta.text();
    throw new Error(`Erro Deepgram ${resposta.status}: ${corpoErro}`);
  }

  const dados = await resposta.json();
  const textoTranscrito = dados?.results?.channels?.[0]?.alternatives?.[0]?.transcript || '';

  return textoTranscrito.trim();
}

// Guarda mensagens que chegaram em sequência rápida, aguardando uma pausa para responder tudo junto
const buffersMensagens = {};
const TEMPO_ESPERA_AGRUPAMENTO_MS = 4000; // espera 4s sem novas mensagens antes de responder

function processarQuandoParar(sock, numeroCliente) {
  if (buffersMensagens[numeroCliente].timer) {
    clearTimeout(buffersMensagens[numeroCliente].timer);
  }

  buffersMensagens[numeroCliente].timer = setTimeout(async () => {
    const textos = buffersMensagens[numeroCliente].textos;
    delete buffersMensagens[numeroCliente];
    const mensagemCombinada = textos.join('\n');

    try {
      console.log(`📩 Mensagem(ns) de ${numeroCliente}: ${mensagemCombinada}`);

      if (quermCardapio(mensagemCombinada)) {
        console.log(`📸 Enviando fotos do cardápio para ${numeroCliente}`);
        await enviarCardapio(sock, numeroCliente);
      }

      const { resposta, pedidoConfirmado } = await responderComIA(numeroCliente, mensagemCombinada);
      await sock.sendMessage(numeroCliente, { text: resposta });
      console.log(`🤖 Resposta enviada: ${resposta}`);

      if (pedidoConfirmado) {
        console.log(`✅ Pedido confirmado por ${numeroCliente}, enviando aviso de preparo`);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        await sock.sendMessage(numeroCliente, {
          text: '🍇 Seu pedido já está sendo preparado com carinho! Assim que ficar pronto, é só aguardar. Obrigado pela preferência! ✨',
        });
      }
    } catch (erro) {
      console.error('Erro ao responder:', erro);
      await sock.sendMessage(numeroCliente, {
        text: 'Desculpe, tive um probleminha aqui 😅 Pode repetir sua mensagem?',
      });
    }
  }, TEMPO_ESPERA_AGRUPAMENTO_MS);
}

// ============================================
// HORÁRIO DE FUNCIONAMENTO (calculado com precisão, não pela IA)
// ============================================
const DIAS_SEMANA = ['Domingo', 'Segunda-feira', 'Terça-feira', 'Quarta-feira', 'Quinta-feira', 'Sexta-feira', 'Sábado'];
const HORA_ABERTURA = 14;
const HORA_FECHAMENTO = 22;
const DIA_FECHADO = 1; // 1 = Segunda-feira

function agoraNoBrasil() {
  // Trunque prático: formata a hora atual no fuso de Brasília e reconstrói um Date com esses valores
  const textoBrasil = new Date().toLocaleString('en-US', { timeZone: 'America/Sao_Paulo' });
  return new Date(textoBrasil);
}

function statusFuncionamento() {
  const status = lerStatus();

  // Fechamento manual (o dono encerrou mais cedo) tem prioridade sobre o horário automático
  if (status.lojaFechadaManualmente) {
    return {
      aberto: false,
      texto: 'Estamos FECHADOS no momento (a loja encerrou mais cedo hoje, por decisão própria). Reabrimos no próximo horário normal de funcionamento (terça a domingo, 14h às 22h).',
    };
  }

  // Prorrogação manual (o dono decidiu ficar aberto além do horário normal, ex: 22h30, 23h)
  if (status.lojaAbertaManualmente) {
    return {
      aberto: true,
      texto: 'Estamos ABERTOS agora (horário estendido hoje, além do normal — por decisão da loja).',
    };
  }

  const agora = agoraNoBrasil();
  const diaSemana = agora.getDay(); // 0=domingo ... 6=sábado
  const hora = agora.getHours();

  const diaAberto = diaSemana !== DIA_FECHADO;
  const dentroDoHorario = hora >= HORA_ABERTURA && hora < HORA_FECHAMENTO;
  const aberto = diaAberto && dentroDoHorario;

  if (aberto) {
    return { aberto: true, texto: 'Estamos ABERTOS agora.' };
  }

  // Está fechado: calcula quando é a próxima abertura
  if (diaAberto && hora < HORA_ABERTURA) {
    return { aberto: false, texto: `Estamos FECHADOS no momento. Abrimos ainda HOJE (${DIAS_SEMANA[diaSemana]}), a partir das 14h.` };
  }

  let proximoDia = (diaSemana + 1) % 7;
  let diasNaFrente = 1;
  while (proximoDia === DIA_FECHADO) {
    proximoDia = (proximoDia + 1) % 7;
    diasNaFrente++;
  }
  const quando = diasNaFrente === 1 ? 'AMANHÃ' : `em ${diasNaFrente} dias (${DIAS_SEMANA[proximoDia]})`;
  return { aberto: false, texto: `Estamos FECHADOS no momento. Nossa próxima abertura é ${quando}, a partir das 14h.` };
}

// ============================================
// REGISTRO DE PEDIDOS
// ============================================
const CAMINHO_PEDIDOS = path.join(__dirname, 'pedidos.json');
const DONO_WHATSAPP = '5533999655277@s.whatsapp.net';

function registrarPedido(numeroCliente, resumoPedido) {
  let pedidos = [];
  try {
    pedidos = JSON.parse(fs.readFileSync(CAMINHO_PEDIDOS, 'utf-8'));
  } catch (erro) {
    pedidos = []; // arquivo ainda não existe, começa do zero
  }

  pedidos.push({
    data: agoraNoBrasil().toLocaleString('pt-BR'),
    numeroCliente,
    resumo: resumoPedido,
  });

  fs.writeFileSync(CAMINHO_PEDIDOS, JSON.stringify(pedidos, null, 2), 'utf-8');
}

// ============================================
// CONEXÃO COM O WHATSAPP (BAILEYS)
// ============================================
async function iniciarBot() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info');

  const sock = makeWASocket({
    auth: state,
    printQRInTerminal: false,
  });

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('\n📱 QR code disponível! Acesse a página do Render para escanear com o WhatsApp:\n');
      qrcodeTerminal.generate(qr, { small: true });
      QRCode.toDataURL(qr, (err, url) => {
        if (!err) qrCodeAtual = url;
      });
    }

    if (connection === 'close') {
      const shouldReconnect =
        new Boom(lastDisconnect?.error)?.output?.statusCode !== DisconnectReason.loggedOut;
      console.log('Conexão fechada. Reconectando:', shouldReconnect);
      if (shouldReconnect) {
        iniciarBot();
      }
    } else if (connection === 'open') {
      console.log('✅ Conectado ao WhatsApp com sucesso! O agente está no ar.');
      qrCodeAtual = null;
    }
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;

    const msg = messages[0];
    if (!msg.message || msg.key.fromMe) return;

    const numeroCliente = msg.key.remoteJid;
    const ehAudio = !!(msg.message.audioMessage);
    let textoMensagem =
      msg.message.conversation ||
      msg.message.extendedTextMessage?.text ||
      '';

    if (!textoMensagem && !ehAudio) return;

    if (numeroCliente.endsWith('@g.us')) {
      console.log(`⏭️  Mensagem de grupo ignorada: ${numeroCliente}`);
      return;
    }

    if (!numeroAutorizado(numeroCliente)) {
      console.log(`⏭️  Mensagem ignorada (número não autorizado): ${numeroCliente}`);
      return;
    }

    try {
      await sock.sendPresenceUpdate('composing', numeroCliente);

      if (ehAudio) {
        console.log(`🎤 Áudio recebido de ${numeroCliente}, transcrevendo...`);
        const bufferAudio = await downloadMediaMessage(msg, 'buffer', {});
        const mimetype = msg.message.audioMessage.mimetype;
        textoMensagem = await transcreverAudio(bufferAudio, mimetype);
        console.log(`📝 Transcrição: ${textoMensagem}`);
      }

      // Agrupa a mensagem no buffer do cliente e agenda o processamento
      // (se chegar outra mensagem antes do tempo de espera, o relógio reinicia)
      if (!buffersMensagens[numeroCliente]) {
        buffersMensagens[numeroCliente] = { textos: [], timer: null };
      }
      buffersMensagens[numeroCliente].textos.push(textoMensagem);
      processarQuandoParar(sock, numeroCliente);
    } catch (erro) {
      console.error('Erro ao processar mensagem recebida:', erro);
      await sock.sendMessage(numeroCliente, {
        text: 'Desculpe, tive um probleminha aqui 😅 Pode repetir sua mensagem?',
      });
    }
  });
}

iniciarBot();
