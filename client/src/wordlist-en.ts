// EFF large word list (7,776 words). Source file SHA-256:
// addd35536511597a02fa0a9ff1e5284677b8883b83e986e43f15a3db996b903e (see DECISIONS.md D-023).
import text from "../wordlists/en.txt";
export default text.split("\n").filter(Boolean);
