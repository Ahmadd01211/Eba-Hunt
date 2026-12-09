import { render, screen, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { expect, it, vi } from "vitest";
import { CategoryPicker } from "./CategoryPicker";
const nodes = [{category:{categoryId:"1", categoryName:"Collectibles"}, childCategoryTreeNodes:[{category:{categoryId:"2",categoryName:"Cards"},leafCategoryTreeNode:true}]},{category:{categoryId:"3",categoryName:"Clothing"},leafCategoryTreeNode:true}];
function Harness(){const [value,setValue]=useState(""); return <><CategoryPicker nodes={nodes} value={value} onChange={setValue}/><output data-testid="chosen">{value}</output></>}
it("navigates siblings and clears a leaf when the parent changes",()=>{render(<Harness/>); fireEvent.change(screen.getByLabelText("Category"),{target:{value:"1"}}); expect(screen.getByTestId("chosen")).toHaveTextContent(""); fireEvent.change(screen.getByLabelText("Subcategory 1"),{target:{value:"2"}}); expect(screen.getByTestId("chosen")).toHaveTextContent("2"); fireEvent.change(screen.getByLabelText("Category"),{target:{value:"3"}}); expect(screen.getByTestId("chosen")).toHaveTextContent("3"); expect(screen.queryByLabelText("Subcategory 1")).not.toBeInTheDocument();});
it("finds leaves by their parent path",()=>{render(<Harness/>);fireEvent.change(screen.getByLabelText("Search categories"),{target:{value:"collectibles"}});expect(screen.getByRole("option",{name:"Collectibles > Cards"})).toBeInTheDocument();fireEvent.change(screen.getByLabelText("Matching categories"),{target:{value:"2"}});expect(screen.getByTestId("chosen")).toHaveTextContent("2");});

it("allows selecting a parent category only in balancing mode",()=>{const onChange=vi.fn();render(<CategoryPicker nodes={nodes} value="" onChange={onChange} allowParent/>);fireEvent.change(screen.getByLabelText("Category"),{target:{value:"1"}});expect(onChange).toHaveBeenCalledWith("1");expect(screen.getByLabelText("Subcategory 1")).not.toBeRequired();});
