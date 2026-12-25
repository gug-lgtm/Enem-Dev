// ============================================================
// Enem Dev — web/script.js adaptado para o Supabase (v2)
// ------------------------------------------------------------
// Substitui o script.js atual do repositório zenvexy/Enem-Dev,
// que lê da API pública enem.dev (https://api.enem.dev/v1).
// Este arquivo lê do Supabase, das tabelas criadas pelo plano v2
// (questions e exam_papers) — Fase 1 já importada em 2026-12-21:
// 62.633 questões, 2.360 provas.
//
// COMO USAR
// 1. No enem.html e no questoes.html, antes da tag do script.js,
//    adicione o SDK do Supabase (uma forma só de criar o cliente):
//      <script src="https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2"></script>
// 2. Cole a sua ANON KEY abaixo (Project Settings > API > anon public).
//    Ela já está no seu Claude (você colou lá em 02/12) e no painel.
//    Nunca coloque a service_role aqui: ela é secreta e fica só no
//    servidor/Colab.
// 3. Substitua web/script.js por este arquivo.
//
// O QUE MUDOU EM RELAÇÃO AO ORIGINAL
// - buscarNaApi mantém as mesmas rotas lógicas (/exams,
//   /exams/{ano}, /exams/{ano}/questions, /exams/{ano}/questions/{n}),
//   mas consulta o Supabase em vez do enem.dev.
// - A página de provas lista as provas do banco, agrupadas por ano
//   (agora são 2.360 provas de várias bancas, não só 15 anos de ENEM).
// - A página de questões abre a questão direto da lista já carregada
//   (sem um fetch extra por questão) e usa source_id como chave,
//   porque o número da questão se repete entre cadernos da mesma prova.
// - Anterior/próximo continua navegando na lista carregada, como no
//   original. O bug do "anterior" que o plano v1 tinha era do código
//   novo do DeepSeek, não do site: o site nunca teve esse bug.
//
// FILTROS — VERIFICADOS NOS DADOS REAIS JÁ IMPORTADOS
// - Área: a coluna `area` só tem 3 valores (linguagens,
//   ciencias_humanas, ciencias_natureza) e vive vazia; por isso o
//   filtro de área combina `area` com `materias`. Matemática não
//   existe como área: filtra só por materias.
//     linguagens        -> area=linguagens OU materias em
//                          {portugues, ingles, espanhol}
//     ciencias-humanas  -> area=ciencias_humanas OU materias em
//                          {geografia, historia}
//     ciencias-natureza -> area=ciencias_natureza OU materias em
//                          {fisica, quimica, biologia}
//     matematica        -> materias contém {matematica}
// - Língua estrangeira: o dataset não tem coluna de idioma, mas
//   `materias` traz 'ingles' e 'espanhol'; o filtro usa isso.
// - Banca: vem do parâmetro ?banca= da URL (a página de provas já
//   passa). Sem ele, o padrão é 'enem_inep', como o site sempre foi.
//
// IMAGENS (FASE 2 — FEITA EM 2026-12-21, SUBSET)
// - 6.294 imagens no Storage (todas do ENEM + as de texto pouco
//   confiável). Questões sem imagem abrem só com o texto. Quando a
//   confiança do texto for menor que 80 e ainda não houver imagem,
//   o site avisa.
// ============================================================

const SUPABASE_URL = 'https://whxdneycuggcghindvpb.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_r6ygBzRgocJYHYU4roF7AA_lKD6aL9F';

// O SDK vem de cdn.jsdelivr.net (tag <script> no HTML). Se ele não
// carregar, window.supabase não existe e o createClient quebraria o
// script inteiro antes mesmo de iniciar a página — a tela ficaria
// presa em "Carregando..." sem nenhuma mensagem. Por isso a criação
// do cliente é protegida: a falha vira um erro visível na página.
let sbClient = null;
let supabaseErro = null;
try {
  if (!window.supabase || typeof window.supabase.createClient !== 'function') {
    throw new Error('O SDK do Supabase não carregou. Verifique a conexão e recarregue a página.');
  }
  // Sem timeout, uma requisição travada deixaria a página em
  // "Carregando..." para sempre. 15 s por requisição, depois erro visível.
  const fetchComTimeout = (url, options = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    return fetch(url, { ...options, signal: controller.signal }).finally(() => clearTimeout(timer));
  };
  sbClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { fetch: fetchComTimeout }
  });
} catch (erro) {
  supabaseErro = erro;
}
const BUCKET = 'question-images';

// ============================================================
// REVISÃO ESPAÇADA
// ------------------------------------------------------------
// Escada de intervalos: quando o usuário acerta uma questão, ela
// volta depois do intervalo da etapa atual (24h na primeira vez,
// depois 3 dias, 6 dias, 14 dias, 30 dias e 60 dias); quando erra,
// volta para 24h. Para mudar o esquema, basta trocar os valores
// abaixo — nada mais no código depende dos números.
// O progresso fica só no navegador do usuário (localStorage, chave
// 'enemdev-revisao-v1'), sem login e sem mudar nada no Supabase.
// `etapa` é o índice do intervalo da PRÓXIMA revisão (0 a 5):
// uma questão nova tem etapa 0 ("Revisão 1 de 6") e volta em 24h.
// ============================================================
const REVISAO_INTERVALOS = [
  24 * 60 * 60 * 1000,      // 24h
  3 * 24 * 60 * 60 * 1000,  // 3 dias
  6 * 24 * 60 * 60 * 1000,  // 6 dias
  14 * 24 * 60 * 60 * 1000, // 14 dias
  30 * 24 * 60 * 60 * 1000, // 30 dias
  60 * 24 * 60 * 60 * 1000  // 60 dias
];
const REVISAO_STORAGE_KEY = 'enemdev-revisao-v1';

function carregarProgressoRevisao() {
  try {
    const bruto = localStorage.getItem(REVISAO_STORAGE_KEY);
    if (!bruto) return {};
    const dados = JSON.parse(bruto);
    return dados && typeof dados === 'object' ? dados : {};
  } catch {
    return {};
  }
}

function salvarProgressoRevisao(progresso) {
  try {
    localStorage.setItem(REVISAO_STORAGE_KEY, JSON.stringify(progresso));
  } catch {
    // Armazenamento indisponível: a revisão fica só nesta sessão.
  }
}

// Registra o resultado de uma questão respondida na escada de revisão.
// Só deve ser chamada quando a resposta foi conferida (gabarito oficial).
function registrarRespostaRevisao(questao, acertou) {
  const progresso = carregarProgressoRevisao();
  const anterior = progresso[questao.id] || {};
  const etapaAtual = typeof anterior.etapa === 'number' ? anterior.etapa : 0;
  // Acertou: a questão volta depois do intervalo da etapa atual e avança
  // uma etapa (teto na última, e continua voltando a cada 60 dias).
  // Errou: volta para a etapa 0, ou seja, volta em 24h.
  const etapa = acertou
    ? Math.min(etapaAtual + 1, REVISAO_INTERVALOS.length - 1)
    : 0;
  const agora = Date.now();
  const intervalo = acertou ? REVISAO_INTERVALOS[etapaAtual] : REVISAO_INTERVALOS[0];
  progresso[questao.id] = {
    etapa,
    proximaRevisao: new Date(agora + intervalo).toISOString(),
    acertos: (anterior.acertos || 0) + (acertou ? 1 : 0),
    erros: (anterior.erros || 0) + (acertou ? 0 : 1),
    ultimaResposta: new Date(agora).toISOString(),
    ano: questao.ano,
    banca: questao.banca,
    bancaNome: questao.bancaNome || questao.banca,
    numero: questao.numero
  };
  salvarProgressoRevisao(progresso);
}

const NOMES_AREAS = {
  linguagens: 'Linguagens',
  'ciencias-humanas': 'Ciências Humanas',
  'ciencias-natureza': 'Ciências da Natureza',
  matematica: 'Matemática'
};

// Valores reais da coluna `area` no banco (com underscore).
const AREA_NO_BANCO = {
  linguagens: 'linguagens',
  'ciencias-humanas': 'ciencias_humanas',
  'ciencias-natureza': 'ciencias_natureza'
};

// Códigos reais da coluna `materias`, conferidos no banco importado.
const MATERIAS_DA_AREA = {
  linguagens: ['portugues', 'ingles', 'espanhol'],
  'ciencias-humanas': ['geografia', 'historia'],
  'ciencias-natureza': ['fisica', 'quimica', 'biologia'],
  matematica: ['matematica']
};

const NOMES_MATERIAS = {
  portugues: 'Português',
  ingles: 'Inglês',
  espanhol: 'Espanhol',
  historia: 'História',
  geografia: 'Geografia',
  fisica: 'Física',
  quimica: 'Química',
  biologia: 'Biologia',
  matematica: 'Matemática',
  // Valores reais de `materias` no banco, contados em 2026-12-25
  // (ver filtro-assunto-log.md) — sem eles, o subtítulo da questão
  // exibiria o código cru em vez do nome em português.
  literatura: 'Literatura',
  filosofia: 'Filosofia',
  sociologia: 'Sociologia',
  frances: 'Francês',
  artes: 'Artes',
  educacao_fisica: 'Educação Física',
  alemao: 'Alemão'
};

// Monta a URL pública da imagem a partir do image_path.
// Retorna null até a Fase 2 preencher image_path.
function montarUrlImagem(image_path) {
  if (!image_path) return null;
  return `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${image_path}`;
}

// Converte uma linha do Supabase para o formato que o site usa.
function adaptarQuestao(row) {
  return {
    id: row.source_id,
    examPaperId: row.exam_paper_id,
    banca: row.banca,
    bancaNome: row.banca_nome,
    nivel: row.nivel,
    ano: row.ano,
    prova: row.prova,
    provaDescricao: row.prova_descricao,
    caderno: row.caderno,
    numero: row.numero,
    variante: row.variante,
    formato: row.formato,
    area: row.area,
    materias: row.materias || [],
    texto: row.texto,
    curadoria: row.curadoria,
    alternativas: row.alternativas || [],
    gabarito: row.gabarito,
    gabaritoSituacao: row.gabarito_situacao,
    gabaritoObservacao: row.gabarito_observacao,
    temGabarito: row.tem_gabarito,
    textoOrigem: row.texto_origem,
    confiancaTexto: row.confianca_texto,
    textoConfiavel: row.confianca_texto == null || row.confianca_texto >= 80,
    flags: row.flags || [],
    duplicataDe: row.duplicata_de,
    paginas: row.paginas || [],
    pdfArquivo: row.pdf_arquivo,
    pdfUrl: row.pdf_url,
    image_url: montarUrlImagem(row.image_path)
  };
}

// A questão só pode ter a resposta conferida quando o gabarito é oficial.
function podeConferirResposta(q) {
  return q.temGabarito && q.gabaritoSituacao === 'oficial' && !!q.gabarito;
}

// Texto a exibir no lugar da conferência quando não há gabarito oficial.
function statusGabarito(q) {
  if (q.gabaritoSituacao === 'anulada') return 'Questão anulada';
  if (q.formato && q.formato !== 'multipla_escolha') return 'Questão sem alternativas para responder';
  return 'Gabarito não publicado';
}

// Mesmas rotas lógicas do buscarNaApi original, agora no Supabase:
//   /exams
//   /exams/{ano}[?banca=...]
//   /exams/{ano}/questions?limit=&offset=[&banca=][&area=][&idioma=][&materias=]
//   /exams/{ano}/questions/{numero}[?banca=]
async function buscarNaApi(rota) {
  if (supabaseErro || !sbClient) {
    throw supabaseErro || new Error('Supabase não inicializado.');
  }
  const [caminho, queryString] = rota.split('?');
  const params = new URLSearchParams(queryString || '');

  // 1) Lista de provas (todas as bancas, ano decrescente).
  if (caminho === '/exams') {
    const provas = [];
    let inicio = 0;
    const pagina = 1000;
    for (;;) {
      const { data, error } = await sbClient
        .from('exam_papers')
        .select('*')
        .order('ano', { ascending: false })
        .range(inicio, inicio + pagina - 1);
      if (error) throw error;
      provas.push(...data);
      if (data.length < pagina) break;
      inicio += pagina;
    }
    return provas.map((p) => ({
      id: p.id,
      year: p.ano,
      title: p.nome,
      banca: p.banca,
      bancaNome: p.banca_nome,
      totalQuestoes: p.total_questoes,
      pdfUrl: p.pdf_url
    }));
  }

  // 2) Detalhe de uma prova de um ano (banca opcional; sem ela, ENEM).
  const detalhe = caminho.match(/^\/exams\/(\d{4})$/);
  if (detalhe) {
    const ano = parseInt(detalhe[1], 10);
    let q = sbClient.from('exam_papers').select('*').eq('ano', ano);
    if (params.get('banca')) q = q.eq('banca', params.get('banca'));
    q = q.order('banca', { ascending: true }).limit(1);
    const { data, error } = await q.maybeSingle();
    if (error) throw error;
    if (!data) throw new Error(`Nenhuma prova encontrada para ${ano}.`);
    // Sem banca na rota, prefere o ENEM quando ele existe no ano.
    if (!params.get('banca')) {
      const { data: enem } = await sbClient
        .from('exam_papers')
        .select('*')
        .eq('ano', ano)
        .eq('banca', 'enem_inep')
        .maybeSingle();
      if (enem) {
        return {
          id: enem.id, year: enem.ano, title: enem.nome, banca: enem.banca,
          bancaNome: enem.banca_nome, totalQuestoes: enem.total_questoes, pdfUrl: enem.pdf_url
        };
      }
    }
    return {
      id: data.id, year: data.ano, title: data.nome, banca: data.banca,
      bancaNome: data.banca_nome, totalQuestoes: data.total_questoes, pdfUrl: data.pdf_url
    };
  }

  // 3) Questões de um ano (com filtros opcionais), paginadas.
  const lista = caminho.match(/^\/exams\/(\d{4})\/questions$/);
  if (lista) {
    const ano = parseInt(lista[1], 10);
    const limit = parseInt(params.get('limit') || '50', 10);
    const offset = parseInt(params.get('offset') || '0', 10);

    let q = sbClient.from('questions').select('*').eq('ano', ano);
    if (params.get('banca')) q = q.eq('banca', params.get('banca'));
    if (params.get('formato')) q = q.eq('formato', params.get('formato'));
    if (params.get('nivel')) q = q.eq('nivel', params.get('nivel'));
    if (params.get('materias')) q = q.contains('materias', [params.get('materias')]);
    if (params.get('idioma') && params.get('idioma') !== 'todas') q = q.contains('materias', [params.get('idioma')]);
    if (params.get('area') && params.get('area') !== 'todas') {
      const area = params.get('area');
      const materias = MATERIAS_DA_AREA[area] || [];
      const valorArea = AREA_NO_BANCO[area];
      if (valorArea) {
        // area tem só 3 valores e vive vazia: aceita a área OU as matérias dela.
        q = q.or(`area.eq.${valorArea},materias.ov.{${materias.join(',')}}`);
      } else {
        // Matemática não existe como área: só pelas matérias.
        q = q.contains('materias', materias);
      }
    }
    if (params.get('incluir_duplicatas') !== 'true') q = q.is('duplicata_de', null);
    // Itens da página de instruções do ENEM 2001-2005 (nº 1-13, ex.:
    // "01. Você deve receber do fiscal..."), marcados com a flag
    // 'instrucao' no banco: não são questões e não aparecem na lista.
    q = q.not('flags', 'cs', '{instrucao}');

    q = q.order('numero', { ascending: true }).range(offset, offset + limit - 1);
    const { data, error } = await q;
    if (error) throw error;
    return {
      questions: data.map(adaptarQuestao),
      metadata: { hasMore: data.length === limit }
    };
  }

  // 4) Uma questão pelo número dentro do ano (compatibilidade; a página
  // de questões não usa mais esta rota: ela abre da lista já carregada).
  const uma = caminho.match(/^\/exams\/(\d{4})\/questions\/(\d+)$/);
  if (uma) {
    const ano = parseInt(uma[1], 10);
    const numero = parseInt(uma[2], 10);
    let q = sbClient.from('questions').select('*').eq('ano', ano).eq('numero', numero);
    if (params.get('banca')) q = q.eq('banca', params.get('banca'));
    const { data, error } = await q.limit(1);
    if (error) throw error;
    if (!data.length) throw new Error(`Questão ${numero} não encontrada em ${ano}.`);
    return adaptarQuestao(data[0]);
  }

  throw new Error(`Rota não suportada pela camada Supabase: ${rota}`);
}



function esperar(milissegundos) {
  return new Promise((resolver) => setTimeout(resolver, milissegundos));
}



function textoSeguro(valor) {
  return String(valor ?? '').replace(/[&<>\"']/g, (caractere) => {
    const trocas = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    };

    return trocas[caractere];
  });
}



function imagemSegura(url, comReservaTexto) {
  try {
    const endereco = new URL(url);

    if (!['http:', 'https:'].includes(endereco.protocol)) {
      return '';
    }

    if (endereco.pathname.endsWith('/broken-image.svg')) {
      return '';
    }

    // Com reserva de texto: se a imagem principal falhar, mostra o texto
    // OCR que ficou oculto no dialog (reserva para não deixar a questão
    // sem enunciado). Só usado na imagem principal da questão.
    const reserva = comReservaTexto
      ? ` onerror="this.closest('#enunciado').querySelector('.texto-ocr')?.removeAttribute('hidden');this.remove()"`
      : '';

    return `<img src="${textoSeguro(endereco.href)}" alt="Imagem da questão" loading="lazy"${reserva}>`;
  } catch {
    return '';
  }
}



function formatarTexto(texto) {
  if (!texto) {
    return '';
  }

  let resultado = textoSeguro(texto);

  resultado = resultado.replace(
    /!\[([^\]]*)\]\((https?:\/\/[^\s)]+)\)/g,
    (_, url) => imagemSegura(url.replaceAll('&amp;', '&'))
  );

  resultado = resultado.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

  return resultado.replaceAll('\n', '<br>');
}



function mostrarErro(elemento, erro) {
  elemento.hidden = false;
  elemento.classList.add('error');
  elemento.textContent = `Não foi possível carregar os dados. ${erro.message}`;
}

// ============================================================
// Textos das alternativas — extraídos do `texto` (OCR) da questão
// ------------------------------------------------------------
// O banco só guarda a LISTA DE LETRAS (`alternativas`: ["A".."E"]); o
// texto de cada opção vive embutido no `texto` integral. Este parser
// recorta o texto de cada opção para exibi-lo DENTRO do botão.
// Regras (medidas em 2026-12-24 sobre 1.564 questões reais do banco —
// ver exibicao-imagem-alternativas-log.md; ~89% das opções ganham texto):
// - Marcadores no início da linha: (A) / A) / A. / A + texto (só
//   maiúscula) / (a) / a). Linha com uma letra sozinha NÃO é marcador
//   (fragmento de OCR); "(A)" sozinha na linha SIM é (texto na linha
//   seguinte, estilo ENEM 2001). "[A]" (EsPCEx, matemática) NÃO é
//   suportado de propósito: o texto OCR dessas opções é lixo.
// - A sequência de marcadores tem que formar exatamente as letras de
//   `alternativas`, em ordem, em posições CONSECUTIVAS na lista de
//   marcadores. Isso descarta falsos positivos do tronco ("A partir
//   da situação...") e sequências de outras questões no mesmo texto.
// - Texto da opção = linhas do marcador até o próximo marcador, sem
//   as linhas de uma letra só. Para no meio: bloco de lixo ("Note e
//   adote:" intercalado, FUVEST) ou linha com maiúscula quando o texto
//   já terminou com pontuação terminal (linha do bloco de notas).
// - Última opção: continuações só em linhas com minúscula (>= 4 chars)
//   ou itens em romanos ("II- ..."), enquanto o texto não termina com
//   pontuação terminal. Se sobrar texto relevante depois e o texto não
//   termina com pontuação terminal, recua (só-letra) — exceto quando o
//   resto começa com um fragmento (< 4 chars) seguido de maiúscula
//   (lixo de OCR, ex.: ENEM 1998 Q5 "(E) ...momentaneamente" + "é").
// - Fallback POR OPÇÃO (nunca inventa nem corta no meio): sem janela
//   de marcadores, texto vazio, > 600 chars, padrões de lixo ou
//   parênteses/aspas desequilibrados -> botão só com a letra, como antes.
//   Opções que SÃO figuras (ex.: ENEM 2008 Q37) caem no fallback e a
//   figura aparece na imagem da questão.
// Retorna { letra: texto | null } ou null (sem janela: tudo só-letra).
// ============================================================

const TERMINAL_PONTUACAO = new Set(['.', '!', '?', ':', ';']);
const FECHADORES_PONTUACAO = new Set([')', ']', '}', '”', '"', "'", '’']);

function ehMinuscula(caractere) {
  return caractere.toLowerCase() !== caractere.toUpperCase()
    && caractere === caractere.toLowerCase();
}

function ehMaiuscula(caractere) {
  return caractere.toLowerCase() !== caractere.toUpperCase()
    && caractere === caractere.toUpperCase();
}

function terminaComPontuacao(texto) {
  let t = (texto || '').trim();

  while (t && FECHADORES_PONTUACAO.has(t[t.length - 1])) {
    t = t.slice(0, -1).trim();
  }

  return !!t && TERMINAL_PONTUACAO.has(t[t.length - 1]);
}

function parentesesEquilibrados(texto) {
  const contar = (caractere) => texto.split(caractere).length - 1;
  return contar('(') === contar(')')
    && contar('“') === contar('”');
}

const RE_MARCADOR_PAREN = /^\(\s*([A-Za-z])\s*\)\s*(.*)$/;
const RE_MARCADOR_PAREN_PONTO = /^([A-Za-z])[.)]\s+(.+)$/;
const RE_MARCADOR_NU = /^([A-E])\s+(.+)$/;
const RE_LETRA_SOLITARIA = /^\(?\s*[A-Ea-e]\s*\)?[.)]?\s*$/;
const RE_ITEM_ROMANO = /^[IVX]{1,4}[-.)]\s+\S/;
const RE_INICIO_LIXO = /^(note\s+e\s+adote|resposta\s+correta|gabarito|quest[aã]o\s*\d|fonte\s*:)/i;
const RES_LIXO_TEXTO = [
  /resposta\s+correta/i,
  /note\s+e\s+adote/i,
  /quest[aã]o\s*\d/i,
  /\bgabarito\b/i,
  /fonte\s*:/i
];

function detectarMarcadorAlternativa(linha) {
  const s = linha.trim();

  if (!s) {
    return null;
  }

  let m = s.match(RE_MARCADOR_PAREN);

  if (m && 'ABCDE'.includes(m[1].toUpperCase())) {
    return { letra: m[1].toUpperCase(), resto: m[2].trim() };
  }

  m = s.match(RE_MARCADOR_PAREN_PONTO);

  if (m && 'ABCDE'.includes(m[1].toUpperCase())) {
    return { letra: m[1].toUpperCase(), resto: m[2].trim() };
  }

  m = s.match(RE_MARCADOR_NU);

  if (m) {
    return { letra: m[1].toUpperCase(), resto: m[2].trim() };
  }

  return null;
}

function ehLetraSolitaria(linha) {
  return RE_LETRA_SOLITARIA.test(linha.trim());
}

function normalizarTextoOpcao(partes) {
  return partes
    .map((p) => p.trim())
    .filter(Boolean)
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function textoOpcaoSuspeito(texto) {
  if (!texto || texto.length > 600) {
    return true;
  }

  if (!parentesesEquilibrados(texto)) {
    return true;
  }

  return RES_LIXO_TEXTO.some((re) => re.test(texto));
}

function extrairTextosAlternativas(texto, letras) {
  if (!texto || !letras || !letras.length) {
    return null;
  }

  const esperado = letras.map((l) => l.toUpperCase());
  const linhas = texto.split('\n');

  const marcadores = [];

  linhas.forEach((linha, i) => {
    const det = detectarMarcadorAlternativa(linha);

    if (det) {
      marcadores.push({ linha: i, letra: det.letra, resto: det.resto });
    }
  });

  let inicio = -1;

  for (let j = 0; j + esperado.length <= marcadores.length; j++) {
    const janela = marcadores.slice(j, j + esperado.length);

    if (janela.map((m) => m.letra).join('') === esperado.join('')) {
      inicio = j;
      break;
    }
  }

  if (inicio < 0) {
    return null;
  }

  const janela = marcadores.slice(inicio, inicio + esperado.length);
  const resultado = {};

  janela.forEach((marcador, k) => {
    const fim = k + 1 < janela.length ? janela[k + 1].linha : linhas.length;
    const partes = [];

    if (marcador.resto) {
      partes.push(marcador.resto);
    }

    if (k + 1 < janela.length) {
      for (let li = marcador.linha + 1; li < fim; li++) {
        const linha = linhas[li];

        if (ehLetraSolitaria(linha)) {
          continue;
        }

        const s = linha.trim();

        if (!s) {
          continue;
        }

        if (RE_INICIO_LIXO.test(s)) {
          break;
        }

        const atual = normalizarTextoOpcao(partes);

        if (ehMaiuscula(s[0]) && terminaComPontuacao(atual)) {
          break;
        }

        partes.push(linha);
      }

      const txt = normalizarTextoOpcao(partes);
      resultado[marcador.letra] = textoOpcaoSuspeito(txt) ? null : txt;
      return;
    }

    // Última opção: continuações restritas (minúscula, item romano).
    let consumidas = 0;
    let parouEmLixo = false;

    for (let li = marcador.linha + 1; li < fim; li++) {
      const linha = linhas[li];

      if (ehLetraSolitaria(linha)) {
        consumidas++;
        continue;
      }

      const s = linha.trim();

      if (!s) {
        consumidas++;
        continue;
      }

      if (RE_INICIO_LIXO.test(s)) {
        parouEmLixo = true;
        break;
      }

      const atual = normalizarTextoOpcao(partes);

      if (RE_ITEM_ROMANO.test(s)) {
        partes.push(linha);
        consumidas++;
      } else if (ehMinuscula(s[0]) && s.length >= 4 && !terminaComPontuacao(atual)) {
        partes.push(linha);
        consumidas++;
      } else {
        break;
      }
    }

    const txt = normalizarTextoOpcao(partes);

    if (textoOpcaoSuspeito(txt)) {
      resultado[marcador.letra] = null;
      return;
    }

    let restoLinhas = [];

    for (let li = marcador.linha + 1 + consumidas; li < fim; li++) {
      const linha = linhas[li];

      if (linha.trim() && !ehLetraSolitaria(linha) && !RE_INICIO_LIXO.test(linha.trim())) {
        restoLinhas.push(linha);
      }
    }

    if (parouEmLixo) {
      restoLinhas = [];
    }

    if (restoLinhas.length && !terminaComPontuacao(txt)) {
      const primeira = restoLinhas[0].trim();
      const segundaOk = restoLinhas.length === 1
        || (restoLinhas[1].trim() && ehMaiuscula(restoLinhas[1].trim()[0]));

      if (!(primeira.length < 4 && segundaOk)) {
        resultado[marcador.letra] = null;
        return;
      }
    }

    resultado[marcador.letra] = txt;
  });

  return resultado;
}

// Preenche o dialog de questão (título, enunciado, imagem e alternativas)
// e configura a conferência da resposta. Função compartilhada pela página
// de Questões e pela página de Revisão — o dialog tem a mesma marcação
// nas duas. Toda resposta conferida (gabarito oficial) é registrada no
// progresso da revisão espaçada (localStorage); sem gabarito oficial não
// há como conferir e nada é registrado.
//
// Exibição (mudança de 2026-12-24, a pedido do Gustavo):
// - COM imagem: a imagem É a questão — o texto extraído por OCR não é
//   exibido (fica no DOM, oculto, só como reserva caso a imagem falhe
//   ao carregar; o aviso de baixa confiança some junto com o texto).
// - SEM imagem: o texto integral continua exibido como antes.
// - Os botões mostram letra + texto da opção (extraído do `texto`);
//   quando o texto não foi extraído com segurança, só a letra, como antes.
function preencherDialogQuestao(questao) {
  document.querySelector('#titulo-questao').textContent =
    `Questão ${questao.numero} — ${questao.bancaNome || questao.banca} ${questao.ano}`;

  const temImagem = !!questao.image_url;
  const imagem = temImagem
    ? imagemSegura(questao.image_url, true)
    : '';
  const avisoConfianca = (!questao.textoConfiavel && !temImagem)
    ? `<p class="note">Texto extraído com confiança de ${questao.confiancaTexto}% — a imagem original desta questão ainda não foi importada.</p>`
    : '';

  document.querySelector('#enunciado').innerHTML = temImagem ? `
    <div class="texto-ocr" hidden>${formatarTexto(questao.texto)}</div>
    ${imagem}
  ` : `
    <div>${formatarTexto(questao.texto)}</div>
    ${avisoConfianca}
  `;

  const alternativas = document.querySelector('#alternativas');
  const resposta = document.querySelector('#resposta');
  resposta.hidden = true;

  if (questao.formato === 'multipla_escolha' && questao.alternativas.length) {
    const textos = extrairTextosAlternativas(questao.texto, questao.alternativas) || {};

    alternativas.innerHTML = questao.alternativas.map((letra) => `
      <button class="alternative" type="button" data-letra="${textoSeguro(letra)}">
        <strong>${textoSeguro(letra)}</strong>${textos[letra] ? `<span>${textoSeguro(textos[letra])}</span>` : ''}
      </button>
    `).join('');

    alternativas.onclick = (evento) => {
      const escolhida = evento.target.closest('[data-letra]');

      if (!escolhida) {
        return;
      }

      if (!podeConferirResposta(questao)) {
        resposta.textContent = statusGabarito(questao);
        resposta.hidden = false;
        alternativas.querySelectorAll('.alternative').forEach((botao) => {
          botao.disabled = true;
        });
        alternativas.onclick = null;
        return;
      }

      const correta = questao.gabarito;

      alternativas.querySelectorAll('.alternative').forEach((botao) => {
        botao.disabled = true;

        if (botao.dataset.letra === correta) {
          botao.classList.add('correct');
        }
      });

      const acertou = escolhida.dataset.letra === correta;

      if (!acertou) {
        escolhida.classList.add('wrong');
      }

      resposta.textContent = acertou
        ? 'Você acertou!'
        : `A resposta correta é ${correta}.`;
      resposta.hidden = false;
      alternativas.onclick = null;

      // Revisão espaçada: a resposta move a questão na escada.
      registrarRespostaRevisao(questao, acertou);
    };
  } else {
    alternativas.innerHTML = '';
    alternativas.onclick = null;
    resposta.textContent = statusGabarito(questao);
    resposta.hidden = false;
  }
}



// Página de provas: GET /exams e GET /exams/{year}.
async function iniciarPaginaProvas() {
  const status = document.querySelector('#provas-status');
  const lista = document.querySelector('#lista-provas');
  const detalhes = document.querySelector('#detalhes-prova');

  let provas = [];

  try {
    provas = await buscarNaApi('/exams');

    // Uma seção por ano, com um cartão por prova (banca) daquele ano.
    const porAno = {};
    provas.forEach((prova) => {
      (porAno[prova.year] = porAno[prova.year] || []).push(prova);
    });
    const anos = Object.keys(porAno).map(Number).sort((a, b) => b - a);

    lista.innerHTML = anos.map((ano) => `
      <h2 class="exam-year">${textoSeguro(ano)}</h2>
      ${porAno[ano].map((prova) => `
        <button class="exam-card" type="button" data-ano="${textoSeguro(prova.year)}" data-banca="${textoSeguro(prova.banca)}">
          <strong>${textoSeguro(prova.title)}</strong>
          <span>${textoSeguro(prova.totalQuestoes || 0)} questões · Ver detalhes →</span>
        </button>
      `).join('')}
    `).join('');

    status.hidden = true;
  } catch (erro) {
    mostrarErro(status, erro);
    return;
  }

  lista.addEventListener('click', async (evento) => {
    const botao = evento.target.closest('[data-ano]');

    if (!botao) {
      return;
    }

    const ano = botao.dataset.ano;
    const banca = botao.dataset.banca;
    const provaDaLista = provas.find(
      (prova) => String(prova.year) === ano && prova.banca === banca
    );

    detalhes.hidden = false;
    document.querySelector('#titulo-prova').textContent = provaDaLista
      ? provaDaLista.title
      : `Provas de ${ano}`;
    document.querySelector('#info-prova').textContent = 'Carregando detalhes...';
    detalhes.scrollIntoView({ behavior: 'smooth' });

    try {
      const prova = await buscarNaApi(`/exams/${ano}?banca=${banca}`);
      mostrarDetalhesProva(prova);
    } catch {
      if (provaDaLista) {
        mostrarDetalhesProva(provaDaLista);
      } else {
        document.querySelector('#info-prova').textContent =
          'Os detalhes completos não estão disponíveis agora. Veja as áreas e abra as questões.';
      }
    }
  });

  function mostrarDetalhesProva(prova) {
    document.querySelector('#titulo-prova').textContent = prova.title;

    document.querySelector('#info-prova').textContent =
      `${prova.totalQuestoes || 0} questões · ${prova.bancaNome || prova.banca} · ${prova.year}`;

    const chips = [
      `<span>${textoSeguro(prova.bancaNome || prova.banca)}</span>`,
      `<span>${textoSeguro(prova.year)}</span>`
    ];
    if (prova.pdfUrl) {
      chips.push(`<a href="${textoSeguro(prova.pdfUrl)}" target="_blank" rel="noopener">PDF oficial</a>`);
    }
    document.querySelector('#areas-prova').innerHTML = chips.join('');
    document.querySelector('#link-questoes').href =
      `questoes.html?year=${prova.year}&banca=${prova.banca}`;
  }
}



// Página de questões: GET /exams/{year}/questions.
async function iniciarPaginaQuestoes() {
  const bancaSelect = document.querySelector('#banca');
  const anoSelect = document.querySelector('#ano');
  const areaSelect = document.querySelector('#area');
  const assuntoSelect = document.querySelector('#assunto');
  const idiomaSelect = document.querySelector('#idioma');
  const nivelSelect = document.querySelector('#nivel');
  const status = document.querySelector('#questoes-status');
  const lista = document.querySelector('#lista-questoes');
  const paginacao = document.querySelector('#paginacao');
  const painel = document.querySelector('#questao-aberta');
  const parametros = new URLSearchParams(window.location.search);

  // Banca vem da página de provas (?banca=); sem ela, o padrão é o ENEM,
  // como o site sempre foi. O filtro da página pode mudar a banca depois.
  let banca = parametros.get('banca') || 'enem_inep';
  let provasDaLista = [];

  let todasQuestoes = [];
  let pagina = 0;
  let carregamentoAtual = 0;
  let carregando = false;
  let indiceAberto = null;
  let aberturaAtual = 0;
  let origemFoco = null;
  const porPagina = 10;

  if (NOMES_AREAS[parametros.get('area')]) {
    areaSelect.value = parametros.get('area');
  }

  if (['ingles', 'espanhol'].includes(parametros.get('language'))) {
    idiomaSelect.value = parametros.get('language');
  }

  // Anos com prova da banca selecionada (ou de todas, sem banca).
  // Mantém o ano escolhido quando ele existe para a nova banca.
  function atualizarAnos() {
    const anos = [...new Set(
      provasDaLista
        .filter((prova) => !banca || prova.banca === banca)
        .map((prova) => prova.year)
    )].sort((a, b) => b - a);
    const anoAtual = anoSelect.value;
    anoSelect.innerHTML = anos.map((ano) => `
      <option value="${textoSeguro(ano)}">${textoSeguro(ano)}</option>
    `).join('');
    if (anos.some((ano) => String(ano) === anoAtual)) {
      anoSelect.value = anoAtual;
    }
  }

  try {
    const provas = await buscarNaApi('/exams');
    provasDaLista = provas;

    // Bancas distintas da lista de provas, com "Todas as bancas".
    const bancas = new Map();
    provas.forEach((prova) => {
      if (!bancas.has(prova.banca)) bancas.set(prova.banca, prova.bancaNome || prova.banca);
    });
    bancaSelect.innerHTML =
      `<option value="">Todas as bancas</option>` +
      [...bancas.entries()]
        .sort((a, b) => a[1].localeCompare(b[1], 'pt-BR'))
        .map(([codigo, nome]) => `<option value="${textoSeguro(codigo)}">${textoSeguro(nome)}</option>`)
        .join('');
    bancaSelect.value = banca;

    atualizarAnos();

    const anoPedido = parametros.get('year');

    if ([...anoSelect.options].some((opcao) => opcao.value === anoPedido)) {
      anoSelect.value = anoPedido;
    }

    carregarQuestoes();
  } catch (erro) {
    mostrarErro(status, erro);
  }

  async function carregarQuestoes() {
    const meuCarregamento = ++carregamentoAtual;
    const ano = anoSelect.value;
    const idioma = idiomaSelect.value;
    const area = areaSelect.value;
    const assunto = assuntoSelect.value;
    const nivel = nivelSelect.value;

    pagina = 0;
    todasQuestoes = [];
    carregando = true;
    bancaSelect.disabled = true;
    anoSelect.disabled = true;
    assuntoSelect.disabled = true;
    idiomaSelect.disabled = true;
    nivelSelect.disabled = true;
    lista.innerHTML = '';
    paginacao.hidden = true;
    status.hidden = false;
    status.classList.remove('error');
    status.textContent = 'Carregando questões...';
    fecharQuestao();

    try {
      let offset = 0;
      let continuar = true;

      // A lista vem em páginas. Carregamos todas para paginar no navegador.
      // Sem o limite de 1 req/s do enem.dev, não há espera entre páginas.
      while (continuar) {
        // Assunto (matéria): filtra por `materias` conter o valor, e
        // combina com os demais filtros (banca, ano, área, idioma,
        // nível) — a camada Supabase já suporta o parâmetro `materias`
        // (`.contains('materias', [valor])`). Vazio = todos os assuntos.
        const rota = `/exams/${ano}/questions?limit=50&offset=${offset}&banca=${banca}&area=${area}&idioma=${idioma}&nivel=${nivel}${assunto ? `&materias=${encodeURIComponent(assunto)}` : ''}`;
        const dados = await buscarNaApi(rota);

        if (meuCarregamento !== carregamentoAtual) {
          return;
        }

        todasQuestoes.push(...dados.questions);
        offset += dados.questions.length;
        continuar = dados.metadata.hasMore && dados.questions.length > 0;

        if (continuar) {
          status.textContent = `Carregando questões... ${todasQuestoes.length}`;
        }
      }

      carregando = false;
      bancaSelect.disabled = false;
      anoSelect.disabled = false;
      assuntoSelect.disabled = false;
      idiomaSelect.disabled = false;
      nivelSelect.disabled = false;
      status.hidden = true;
      mostrarLista();
    } catch (erro) {
      if (meuCarregamento === carregamentoAtual) {
        carregando = false;
        bancaSelect.disabled = false;
        anoSelect.disabled = false;
        assuntoSelect.disabled = false;
        idiomaSelect.disabled = false;
        nivelSelect.disabled = false;
        mostrarErro(status, erro);
      }
    }
  }

  // O filtro de área e idioma já foi aplicado no Supabase, em carregarQuestoes.
  function questoesFiltradas() {
    return todasQuestoes;
  }

  function mostrarLista() {
    const filtradas = questoesFiltradas();
    const totalPaginas = Math.ceil(filtradas.length / porPagina);
    const visiveis = filtradas.slice(pagina * porPagina, (pagina + 1) * porPagina);

    lista.innerHTML = visiveis.map((questao) => `
      <button class="question-card" type="button" data-id="${textoSeguro(questao.id)}">
        <strong>${textoSeguro(`Questão ${questao.numero}`)}</strong>
        <span>${textoSeguro(subtituloQuestao(questao))}</span>
      </button>
    `).join('');

    if (!filtradas.length) {
      status.hidden = false;
      status.textContent = 'Nenhuma questão encontrada para essa seleção.';
    } else {
      status.hidden = true;
    }

    paginacao.hidden = totalPaginas <= 1;
    document.querySelector('#pagina-atual').textContent =
      `Página ${pagina + 1} de ${totalPaginas}`;
    document.querySelector('#anterior').disabled = pagina === 0;
    document.querySelector('#proxima').disabled = pagina >= totalPaginas - 1;
  }

  function subtituloQuestao(questao) {
    const partes = [questao.bancaNome || questao.banca, String(questao.ano)];
    if (questao.caderno) partes.push(`Caderno ${questao.caderno}`);
    if (questao.materias.length) {
      partes.push(questao.materias.map((m) => NOMES_MATERIAS[m] || m).join(', '));
    } else if (questao.area) {
      partes.push(NOMES_AREAS[questao.area] || questao.area);
    }
    return partes.join(' · ');
  }

  async function abrirQuestao(id) {
    const filtradas = questoesFiltradas();
    const posicao = filtradas.findIndex((questao) => String(questao.id) === String(id));

    if (posicao < 0) {
      return;
    }

    const questao = filtradas[posicao];
    indiceAberto = String(id);
    const botaoAnterior = document.querySelector('#questao-anterior');
    const botaoProxima = document.querySelector('#proxima-questao');

    document.querySelector('#posicao-questao').textContent =
      `Questão ${posicao + 1} de ${filtradas.length}`;

    botaoAnterior.hidden = posicao === 0;
    botaoAnterior.disabled = false;
    botaoProxima.hidden = posicao === filtradas.length - 1;
    botaoProxima.disabled = false;
    document.querySelector('#fim-questoes').hidden = !botaoProxima.hidden;

    if (!painel.open) {
      origemFoco = document.activeElement;
      painel.showModal();
      document.body.classList.add('question-open');
    }

    painel.scrollTop = 0;
    // Título, enunciado, imagem e conferência da resposta: função
    // compartilhada com a página de Revisão (mesmo dialog, mesma lógica;
    // responder aqui também registra o resultado na revisão espaçada).
    preencherDialogQuestao(questao);
  }

  function finalizarQuestao() {
    if (indiceAberto === null && origemFoco === null) {
      return;
    }

    aberturaAtual++;
    indiceAberto = null;
    document.body.classList.remove('question-open');
    origemFoco?.focus({ preventScroll: true });
    origemFoco = null;
  }

  function fecharQuestao() {
    if (painel.open) {
      painel.close();
      finalizarQuestao();
    }
  }

  painel.addEventListener('close', () => {
    if (!painel.open && indiceAberto !== null) {
      finalizarQuestao();
    }
  });

  anoSelect.addEventListener('change', carregarQuestoes);
  assuntoSelect.addEventListener('change', carregarQuestoes);
  idiomaSelect.addEventListener('change', carregarQuestoes);

  bancaSelect.addEventListener('change', () => {
    banca = bancaSelect.value;
    atualizarAnos();
    if (!carregando) {
      carregarQuestoes();
    }
  });

  nivelSelect.addEventListener('change', carregarQuestoes);

  areaSelect.addEventListener('change', () => {
    pagina = 0;
    fecharQuestao();

    if (!carregando) {
      carregarQuestoes();
    }
  });

  lista.addEventListener('click', (evento) => {
    const botao = evento.target.closest('[data-id]');

    if (botao) {
      abrirQuestao(botao.dataset.id);
    }
  });

  document.querySelector('#anterior').addEventListener('click', () => {
    pagina--;
    fecharQuestao();
    mostrarLista();
  });

  document.querySelector('#proxima').addEventListener('click', () => {
    pagina++;
    fecharQuestao();
    mostrarLista();
  });

  function mudarQuestao(direcao) {
    const filtradas = questoesFiltradas();
    const posicao = filtradas.findIndex((questao) => String(questao.id) === indiceAberto);
    const novaPosicao = posicao + direcao;
    const destino = filtradas[novaPosicao];

    if (posicao < 0 || !destino) {
      return;
    }

    abrirQuestao(destino.id);
  }

  document.querySelector('#questao-anterior').addEventListener('click', () => mudarQuestao(-1));
  document.querySelector('#proxima-questao').addEventListener('click', () => mudarQuestao(1));

  document.querySelector('#fechar-questao').addEventListener('click', fecharQuestao);
}



// Página de Revisão: revisão espaçada das questões já respondidas.
// O progresso vive no localStorage; aqui buscamos do Supabase só as
// questões que estão no progresso (por source_id, em lotes de 100).
async function iniciarPaginaRevisao() {
  const status = document.querySelector('#revisao-status');
  const resumo = document.querySelector('#revisao-resumo');
  const vazio = document.querySelector('#revisao-vazio');
  const secaoVencidas = document.querySelector('#secao-vencidas');
  const secaoProximas = document.querySelector('#secao-proximas');
  const listaVencidas = document.querySelector('#lista-vencidas');
  const listaProximas = document.querySelector('#lista-proximas');
  const painel = document.querySelector('#questao-aberta');

  let vencidas = [];
  let proximas = [];
  let indiceAberto = null;
  let origemFoco = null;

  async function buscarQuestoesRevisao(ids) {
    const questoes = [];
    for (let i = 0; i < ids.length; i += 100) {
      const lote = ids.slice(i, i + 100);
      const { data, error } = await sbClient
        .from('questions')
        .select('*')
        .in('source_id', lote)
        .not('flags', 'cs', '{instrucao}');
      if (error) throw error;
      questoes.push(...(data || []));
    }
    return questoes.map(adaptarQuestao);
  }

  function ordenarPorProxima(a, b) {
    return new Date(a.revisao.proximaRevisao) - new Date(b.revisao.proximaRevisao);
  }

  // Reclassifica vencidas/próximas a partir do progresso atual.
  // Responder uma questão no dialog move ela na escada, então a lista
  // é refeita quando o dialog fecha.
  function renderizar() {
    const progresso = carregarProgressoRevisao();
    const agora = Date.now();
    const todas = [...vencidas, ...proximas];
    vencidas = [];
    proximas = [];
    todas.forEach((questao) => {
      const p = progresso[questao.id];
      if (!p) return;
      questao.revisao = p;
      if (new Date(p.proximaRevisao).getTime() <= agora) vencidas.push(questao);
      else proximas.push(questao);
    });
    vencidas.sort(ordenarPorProxima);
    proximas.sort(ordenarPorProxima);

    const temAlguma = vencidas.length + proximas.length > 0;
    vazio.hidden = temAlguma;
    resumo.hidden = !temAlguma;
    secaoVencidas.hidden = !temAlguma;
    secaoProximas.hidden = !temAlguma;
    resumo.textContent = `Para revisar hoje: ${vencidas.length} · Próximas: ${proximas.length}`;

    listaVencidas.innerHTML = vencidas.length ? vencidas.map((questao) => `
      <button class="question-card" type="button" data-id="${textoSeguro(questao.id)}">
        <strong>${textoSeguro(`Questão ${questao.numero} — ${questao.bancaNome || questao.banca} ${questao.ano}`)}</strong>
        <span>${textoSeguro(textoVencimento(questao.revisao))} · Revisão ${questao.revisao.etapa + 1} de ${REVISAO_INTERVALOS.length}</span>
      </button>
    `).join('') : `<p class="note">Nenhuma revisão pendente — responda questões na aba Questões e elas voltam aqui no esquema de 24h, 3 dias, 6 dias, 14 dias, 30 dias e 60 dias.</p>`;

    listaProximas.innerHTML = proximas.length ? proximas.map((questao) => `
      <button class="question-card" type="button" data-id="${textoSeguro(questao.id)}">
        <strong>${textoSeguro(`Questão ${questao.numero} — ${questao.bancaNome || questao.banca} ${questao.ano}`)}</strong>
        <span>Próxima revisão em ${textoSeguro(formatarData(questao.revisao.proximaRevisao))} · Revisão ${questao.revisao.etapa + 1} de ${REVISAO_INTERVALOS.length}</span>
      </button>
    `).join('') : '<p class="note">Nada agendado por enquanto.</p>';
  }

  function abrirQuestaoRevisao(id) {
    const ordem = [...vencidas, ...proximas];
    const posicao = ordem.findIndex((questao) => String(questao.id) === String(id));

    if (posicao < 0) {
      return;
    }

    const questao = ordem[posicao];
    indiceAberto = String(id);
    const botaoAnterior = document.querySelector('#questao-anterior');
    const botaoProxima = document.querySelector('#proxima-questao');

    document.querySelector('#posicao-questao').textContent =
      `Questão ${posicao + 1} de ${ordem.length}`;

    botaoAnterior.hidden = posicao === 0;
    botaoAnterior.disabled = false;
    botaoProxima.hidden = posicao === ordem.length - 1;
    botaoProxima.disabled = false;
    document.querySelector('#fim-questoes').hidden = !botaoProxima.hidden;

    if (!painel.open) {
      origemFoco = document.activeElement;
      painel.showModal();
      document.body.classList.add('question-open');
    }

    painel.scrollTop = 0;
    preencherDialogQuestao(questao);
  }

  function finalizarQuestao() {
    if (indiceAberto === null && origemFoco === null) {
      return;
    }

    indiceAberto = null;
    document.body.classList.remove('question-open');
    origemFoco?.focus({ preventScroll: true });
    origemFoco = null;
    renderizar();
  }

  function fecharQuestao() {
    if (painel.open) {
      painel.close();
      finalizarQuestao();
    }
  }

  function mudarQuestao(direcao) {
    const ordem = [...vencidas, ...proximas];
    const posicao = ordem.findIndex((questao) => String(questao.id) === indiceAberto);
    const novaPosicao = posicao + direcao;
    const destino = ordem[novaPosicao];

    if (posicao < 0 || !destino) {
      return;
    }

    abrirQuestaoRevisao(destino.id);
  }

  painel.addEventListener('close', () => {
    if (!painel.open && indiceAberto !== null) {
      finalizarQuestao();
    }
  });

  listaVencidas.addEventListener('click', (evento) => {
    const botao = evento.target.closest('[data-id]');
    if (botao) abrirQuestaoRevisao(botao.dataset.id);
  });

  listaProximas.addEventListener('click', (evento) => {
    const botao = evento.target.closest('[data-id]');
    if (botao) abrirQuestaoRevisao(botao.dataset.id);
  });

  document.querySelector('#questao-anterior').addEventListener('click', () => mudarQuestao(-1));
  document.querySelector('#proxima-questao').addEventListener('click', () => mudarQuestao(1));
  document.querySelector('#fechar-questao').addEventListener('click', fecharQuestao);

  try {
    const progresso = carregarProgressoRevisao();
    const ids = Object.keys(progresso);

    if (!ids.length) {
      status.hidden = true;
      renderizar();
      return;
    }

    if (supabaseErro || !sbClient) {
      throw supabaseErro || new Error('Supabase não inicializado.');
    }

    const questoes = await buscarQuestoesRevisao(ids);
    const encontradas = new Set(questoes.map((questao) => questao.id));

    // Remove do progresso os ids que não existem mais no banco.
    const limpo = {};
    ids.forEach((id) => {
      if (encontradas.has(id)) limpo[id] = progresso[id];
    });
    if (Object.keys(limpo).length !== ids.length) salvarProgressoRevisao(limpo);

    const agora = Date.now();
    questoes.forEach((questao) => {
      questao.revisao = progresso[questao.id];
      if (new Date(questao.revisao.proximaRevisao).getTime() <= agora) vencidas.push(questao);
      else proximas.push(questao);
    });
    vencidas.sort(ordenarPorProxima);
    proximas.sort(ordenarPorProxima);

    status.hidden = true;
    renderizar();
  } catch (erro) {
    mostrarErro(status, erro);
  }
}

function formatarData(iso) {
  const data = new Date(iso);
  return data.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function textoVencimento(progresso) {
  const dias = Math.floor(
    (Date.now() - new Date(progresso.proximaRevisao).getTime()) / (24 * 60 * 60 * 1000)
  );
  if (dias <= 0) return 'Vence hoje';
  if (dias === 1) return 'Venceu há 1 dia';
  return `Venceu há ${dias} dias`;
}

// Home: mostra "Você tem N revisões para hoje" quando há questões vencidas.
function atualizarBannerRevisao(banner) {
  const progresso = carregarProgressoRevisao();
  const agora = Date.now();
  const vencidas = Object.values(progresso).filter(
    (p) => p.proximaRevisao && new Date(p.proximaRevisao).getTime() <= agora
  ).length;
  if (!vencidas) return;
  const texto = banner.querySelector('#revisao-banner-texto');
  if (texto) {
    texto.textContent = vencidas === 1
      ? 'Você tem 1 revisão para hoje.'
      : `Você tem ${vencidas} revisões para hoje.`;
  }
  banner.hidden = false;
}



if (document.body.dataset.page === 'provas') {
  iniciarPaginaProvas();
}

if (document.body.dataset.page === 'questoes') {
  iniciarPaginaQuestoes();
}

if (document.body.dataset.page === 'revisao') {
  iniciarPaginaRevisao();
}

// Home: banner de revisões do dia (só aparece quando há vencidas).
const bannerRevisao = document.querySelector('#revisao-banner');
if (bannerRevisao) {
  atualizarBannerRevisao(bannerRevisao);
}
