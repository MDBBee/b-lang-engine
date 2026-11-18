import { TaxiExamKnowledgeBaseService } from "../src/modules/taxi-exam/services/knowledge-base.service.js";
import { TAXI_EXAM_SECTIONS } from "../src/modules/taxi-exam/questions.js";

const kb = new TaxiExamKnowledgeBaseService();
for (const section of TAXI_EXAM_SECTIONS) {
  const sources = await kb.getSources(section.id, "", 1000);
  const leaked = sources.filter((s) => /not_yet_in_force|superseded/.test(s.path));
  console.log(String(sources.length).padStart(4), section.id, leaked.length ? `!! LEAKED ${leaked.length}` : "");
}
