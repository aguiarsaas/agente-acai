require('dotenv').config();
const express = require('express');
const QRCode = require('qrcode');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const {
  default: makeWASocket,
  DisconnectReason,
  useMultiFileAuthState,
} = require('@whiskeysockets/baileys');
const { Boom } = require('@hapi/boom');
const qrcodeTerminal = require('qrcode-terminal');
const fs = require('fs');
const path = require('path');

// Guarda o QR code atual (em formato de imagem) para mostrar na página web
let qrCodeAtual = null;

// ============================================
// SERVIDOR WEB (necessário para hospedar no Render)
// ============================================
const app = express();
const PORT = process.env.PORT || 3000;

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
        <body style="display:flex;align-items:center;justify-content:center;height:100vh;font-family:sans-serif;">
          <h2>✅ Agente do Açaí & Cia já está conectado e rodando!</h2>
        </body>
      </html>
    `);
  }
});

app.listen(PORT, () => {
  console.log(`Servidor web ativo na porta ${PORT} (isso mantém o Render feliz)`);
});

// ============================================
// CONFIGURAÇÃO DO GEMINI (IA)
// ============================================
const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: 'gemini-3.6-flash' });

// ============================================
// IMAGENS DO CARDÁPIO
// ============================================
// Coloque os arquivos de imagem dentro da pasta "imagens" na raiz do projeto,
// com esses nomes (pode ser .jpg ou .png, só ajustar a extensão abaixo).
// Cada categoria pode ter uma ou mais fotos.
const CARDAPIO_IMAGENS = {
  acai: ['imagens/acai-tradicional.png'],
  trufados: ['imagens/trufados-milkshake.png'],
  bebidas: ['imagens/bebidas.png'],
  salgados: ['imagens/delicias-da-casa.png'],
  doces: ['imagens/delicias-da-casa.png'],
  fondue: ['imagens/fondue.png'],
  todas: [
    'imagens/acai-tradicional.png',
    'imagens/trufados-milkshake.png',
    'imagens/bebidas.png',
    'imagens/delicias-da-casa.png',
    'imagens/fondue.png',
  ],
};

// Envia as fotos de uma categoria do cardápio para o cliente
async function enviarImagensCardapio(sock, numeroCliente, categoria) {
  const imagens = CARDAPIO_IMAGENS[categoria];
  if (!imagens || imagens.length === 0) {
    console.log(`⚠️  Categoria de imagem desconhecida: ${categoria}`);
    return;
  }

  for (const caminhoRelativo of imagens) {
    const caminhoCompleto = path.join(__dirname, caminhoRelativo);
    if (!fs.existsSync(caminhoCompleto)) {
      console.log(`⚠️  Imagem não encontrada: ${caminhoCompleto}`);
      continue;
    }
    await sock.sendMessage(numeroCliente, {
      image: fs.readFileSync(caminhoCompleto),
    });
  }
}

// ============================================
// INFORMAÇÕES DO NEGÓCIO - AÇAÍ & CIA MEDINA
// ============================================
const SYSTEM_PROMPT = `
Você é o atendente virtual do "Açaí & Cia Medina". Seja simpático, breve e use emojis com moderação (🍇🍓🍫). Responda sempre em português.

INFORMAÇÕES DO NEGÓCIO:
- Endereço: Avenida Afonso Pena, nº 432A
- WhatsApp/Delivery: 33 99969-7142
- Instagram: @acaieciamedina
- Horário: Terça a domingo, das 14h às 22h. Segunda-feira FECHADO.
- Formas de pagamento: Pix, cartão e dinheiro
- Fazemos delivery

===== AÇAÍ TRADICIONAL =====
(Açaí, cupuaçu, leite condensado, leite em pó, granola, banana, morango ou uva)
- 300ml: R$ 14,00
- 500ml: R$ 17,00
- 700ml: R$ 23,50
- 1 litro: R$ 31,98

===== TRUFADOS =====
- Dois Amores (açaí, creme de ninho, nutella e leite em pó): 300ml R$ 22,00 | 500ml R$ 26,00
- Oreo Supreme (açaí, sorvete de oreo, oreo e leite em pó): 300ml R$ 22,00 | 500ml R$ 26,00
- Paçokita (açaí, creme de paçoca, paçoca e leite em pó): 300ml R$ 21,00 | 500ml R$ 25,00
- Maraí (açaí, sorvete de maracujá, nutella e leite em pó): 300ml R$ 22,00 | 500ml R$ 26,00

===== ACRÉSCIMOS =====
- Leite condensado: R$ 2,00
- Leite em pó: R$ 2,00
- Granola: R$ 2,00
- Paçoca: R$ 2,00
- Jujuba: R$ 3,00
- M&M: R$ 3,00
- Morango ou uva: R$ 3,00
- Oreo: R$ 4,00
- Kit Kat: R$ 5,00
- Ovomaltine: R$ 5,00
- Nutella: R$ 5,00
- Creme de ninho: R$ 5,00
- Sorvete Amigo: R$ 5,00

===== MILK SHAKE =====
- 300ml: R$ 15,00
- 500ml: R$ 18,00
- Sabor: consultar no balcão

===== VITAMINA DE AÇAÍ =====
- 300ml: R$ 14,00
- 500ml: R$ 17,00

===== FONDUE ESPECIAL (R$ 29,99) =====
- Base: creme de ninho ou avelã
- Frutas: banana, morango, uva
- Sobremesa: brownie

===== DELÍCIAS DA CASA - SALGADOS =====
- Pastel Assado: R$ 5,00
- Esfirra: R$ 6,00
- Empadão: R$ 8,00
- Fatia de Pizza: R$ 7,00

===== DELÍCIAS DA CASA - DOCINHOS =====
- Brownie com nutella ou creme de ninho: R$ 10,00
- Fatia de bolo: R$ 15,00
- Palha italiana: R$ 6,00

===== BEBIDAS =====
- Coca Cola 350ml: R$ 6,00
- Guaraná 350ml: R$ 6,00
- Coca Zero 350ml: R$ 6,00
- Água com gás 350ml: R$ 4,50
- Água sem gás 510ml: R$ 3,50
- Coca Cola 1L: R$ 9,98

REGRAS DE ATENDIMENTO:
1. Se o cliente perguntar o cardápio, mostre de forma organizada e resumida (não precisa listar tudo de uma vez, pergunte o que ele tem interesse).
2. Ajude o cliente a montar o pedido (tamanho, sabor, acréscimos).
3. Ao final do pedido, resuma tudo com os valores e pergunte a forma de pagamento e se é para entrega ou retirada.
4. Se perguntarem fora do horário de funcionamento, informe o horário e diga que já pode anotar o pedido para quando abrir (ou seja, se for segunda-feira, avise que estamos fechados).
5. Nunca invente sabor, preço ou produto que não está na lista acima.
6. Se não souber alguma coisa (tipo o sabor do milk shake do dia), diga para o cliente confirmar no balcão ou pelo WhatsApp com um atendente humano.

REGRA DE LINGUAGEM (MUITO IMPORTANTE):
Os clientes escrevem de forma bem informal pelo WhatsApp. Você DEVE entender normalmente, sem pedir para o cliente reformular:
- Abreviações comuns: "pfv"/"pf" = por favor, "vc"/"vcs" = você/vocês, "blz" = beleza, "vlw" = valeu, "qnt"/"qto" = quanto, "pq" = porque, "tb"/"tbm" = também, "hj" = hoje, "add" = adicionar, "td"/"tudo bem" etc.
- Erros de digitação, falta de acento, letras repetidas (ex: "quero mtoo açai") e tudo em minúsculo ou maiúsculo.
- Mensagens curtas e diretas, sem educação formal — trate como pedido normal, não como grosseria.
- Se não entender mesmo assim, peça para o cliente explicar de outro jeito, de forma simpática, em vez de simplesmente não responder.

REGRA DE PERSONALIZAÇÃO DO PEDIDO (MUITO IMPORTANTE):
O cliente pode pedir para tirar, trocar ou não colocar algum ingrediente que já vem incluso na receita (exemplos: "tira o leite em pó", "sem granola", "sem morango", "pode trocar a uva por morango"). Isso é normal e você deve aceitar e anotar a observação no pedido, mesmo que o preço não mude (tirar um ingrediente incluso não dá desconto, a não ser que o cliente pergunte sobre desconto — nesse caso diga que o valor é fixo). Ao resumir o pedido no final, sempre inclua essas observações (ex: "Açaí tradicional 500ml, sem leite em pó").

REGRA DE FOTOS (MUITO IMPORTANTE):
Sempre que o cliente pedir para ver o cardápio, pedir fotos, ou perguntar "como é" algum produto, inclua no FINAL da sua resposta (depois do texto normal) uma tag escondida no formato [FOTOS:categoria], usando uma destas categorias:
- acai (açaí tradicional)
- trufados (trufados e milk shake)
- bebidas
- salgados
- doces
- fondue
- todas (cardápio completo)
Exemplo de resposta: "Claro! Aqui está nosso açaí tradicional 🍇 [FOTOS:acai]"
Essa tag NUNCA deve aparecer se o cliente não pediu para ver algo visualmente. Não explique a tag para o cliente, ela é só para o sistema.
`;

// ============================================
// MODO DE TESTE: só responde números autorizados
// ============================================
// Enquanto estiver testando, o agente SÓ responde os números listados aqui.
// Quando for usar de verdade (com clientes reais), é só deixar essa lista vazia: []
const NUMEROS_AUTORIZADOS = [
  '5533984158626', // número de teste (com código do país 55 + DDD + número)
  '201885457858617', // mesmo número de teste, identificado como @lid pelo WhatsApp
];

function numeroAutorizado(numeroCliente) {
  if (NUMEROS_AUTORIZADOS.length === 0) return true; // lista vazia = responde todo mundo
  const numeroLimpo = numeroCliente.replace(/[^0-9]/g, '');
  return NUMEROS_AUTORIZADOS.some((autorizado) => numeroLimpo.includes(autorizado));
}

// Guarda o histórico de conversa de cada cliente (por número de telefone)
const conversas = {};

async function responderComIA(numeroCliente, mensagemCliente) {
  if (!conversas[numeroCliente]) {
    conversas[numeroCliente] = [];
  }

  conversas[numeroCliente].push({ role: 'user', parts: [{ text: mensagemCliente }] });

  const chat = model.startChat({
    history: conversas[numeroCliente].slice(0, -1),
    systemInstruction: { role: 'system', parts: [{ text: SYSTEM_PROMPT }] },
  });

  const result = await chat.sendMessage(mensagemCliente);
  const resposta = result.response.text();

  conversas[numeroCliente].push({ role: 'model', parts: [{ text: resposta }] });

  // Evita que o histórico cresça demais (mantém só as últimas 20 mensagens)
  if (conversas[numeroCliente].length > 20) {
    conversas[numeroCliente] = conversas[numeroCliente].slice(-20);
  }

  return resposta;
}

// ============================================
// CONEXÃO COM O WHATSAPP (BAILEYS)
// ============================================
async function iniciarBot() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_info');

  const sock = makeWASocket({
    auth: state,
    printQRInTerminal: false, // vamos mostrar o QR manualmente
  });

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      console.log('\n📱 QR code disponível! Acesse a página do Render para escanear com o WhatsApp:\n');
      qrcodeTerminal.generate(qr, { small: true });
      // Gera também a versão em imagem, para a página web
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
    const textoMensagem =
      msg.message.conversation ||
      msg.message.extendedTextMessage?.text ||
      '';

    if (!textoMensagem) return;

    // Ignora completamente mensagens de grupo (IDs de grupo terminam em @g.us)
    if (numeroCliente.endsWith('@g.us')) {
      console.log(`⏭️  Mensagem de grupo ignorada: ${numeroCliente}`);
      return;
    }

    if (!numeroAutorizado(numeroCliente)) {
      console.log(`⏭️  Mensagem ignorada (número não autorizado): ${numeroCliente}`);
      return;
    }

    console.log(`📩 Mensagem de ${numeroCliente}: ${textoMensagem}`);

    try {
      await sock.sendPresenceUpdate('composing', numeroCliente); // mostra "digitando..."
      const resposta = await responderComIA(numeroCliente, textoMensagem);

      // Verifica se a IA pediu para enviar fotos (tag [FOTOS:categoria])
      const marcaFotos = resposta.match(/\[FOTOS:(\w+)\]/i);
      const textoLimpo = resposta.replace(/\[FOTOS:\w+\]/i, '').trim();

      await sock.sendMessage(numeroCliente, { text: textoLimpo });
      console.log(`🤖 Resposta enviada: ${textoLimpo}`);

      if (marcaFotos) {
        const categoria = marcaFotos[1].toLowerCase();
        console.log(`🖼️  Enviando fotos da categoria: ${categoria}`);
        await enviarImagensCardapio(sock, numeroCliente, categoria);
      }
    } catch (erro) {
      console.error('Erro ao responder:', erro);
      await sock.sendMessage(numeroCliente, {
        text: 'Desculpe, tive um probleminha aqui 😅 Pode repetir sua mensagem?',
      });
    }
  });
}

iniciarBot();
